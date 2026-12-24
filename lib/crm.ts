/**
 * The connection to the CRM, version 1 of docs/crm-connection.md.
 *
 * Off unless all three settings are present, and then only for the one
 * workspace they name. This is the only file that talks to the CRM.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import { loadHistory, type HistoryMessage } from "@/lib/conversation-history";
import { summarizeChat } from "@/lib/ai";

type Client = SupabaseClient<Database>;
type OutboxRow = Database["public"]["Tables"]["crm_outbox"]["Row"];
type RequestType = OutboxRow["type"];

interface CrmConfig {
  url: string;
  key: string;
}

export function crmConfig(workspaceId: string): CrmConfig | null {
  const url = process.env.CRM_ROUTE_URL?.trim();
  const key = process.env.CRM_ROUTE_KEY?.trim();
  if (!url || !key || process.env.CRM_WORKSPACE_ID?.trim() !== workspaceId) return null;
  if (!url.startsWith("https://")) {
    console.error("CRM_ROUTE_URL must start with https://; the CRM connection stays off");
    return null;
  }
  return { url, key };
}

type Answer =
  | { kind: "ok"; body: Record<string, any> }
  | { kind: "refused"; code: string; message: string }
  | { kind: "unavailable"; message: string };

async function ask(config: CrmConfig, body: object, timeoutMs: number): Promise<Answer> {
  let response: Response;
  let data: Record<string, any> | null;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Auth": config.key },
      body: JSON.stringify(body),
      // The key must never travel to another address.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    data = await response.json().catch(() => null);
  } catch (err) {
    return {
      kind: "unavailable",
      message: err instanceof Error && err.name === "TimeoutError" ? "no answer in time" : "no connection",
    };
  }
  if (response.ok && data && typeof data === "object") return { kind: "ok", body: data };
  if (response.status === 400 || response.status === 422) {
    return {
      kind: "refused",
      code: String(data?.code ?? response.status),
      message: String(data?.message ?? "The CRM did not accept it").slice(0, 300),
    };
  }
  return { kind: "unavailable", message: `answer ${response.status}` };
}

// ── Who the person is ────────────────────────────────────────────────────────

async function loadChat(supabase: Client, conversationId: string) {
  const { data: conversation, error } = await supabase
    .from("conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();
  if (error) throw new Error(`conversation could not be loaded: ${error.message}`);
  if (!conversation || conversation.platform !== "instagram") return null;

  const [channel, person] = await Promise.all([
    supabase
      .from("channels")
      .select("late_account_id, username")
      .eq("id", conversation.channel_id)
      .single(),
    supabase
      .from("contact_channels")
      .select("platform_sender_id, platform_username")
      .eq("contact_id", conversation.contact_id)
      .eq("channel_id", conversation.channel_id)
      .limit(1)
      .maybeSingle(),
  ]);
  if (channel.error || person.error) {
    throw new Error(`contact could not be loaded: ${(channel.error ?? person.error)!.message}`);
  }
  if (!person.data?.platform_sender_id) return null;
  return {
    conversation,
    identity: {
      platform: "INSTAGRAM",
      accountRef: channel.data.late_account_id,
      accountHandle: channel.data.username,
      senderId: person.data.platform_sender_id,
      handle: person.data.platform_username?.replace(/^@/, "") || null,
    },
  };
}
type Chat = NonNullable<Awaited<ReturnType<typeof loadChat>>>;

// ── Before an automatic message ──────────────────────────────────────────────

export type ContactVerdict = "allowed" | "blocked" | "unavailable";

const CHECK_TIMEOUT_MS = 3000;
/** After a missing answer, don't make every other message wait three seconds too. */
const COOL_OFF_MS = 30_000;
let unavailableUntil = 0;

/** Whether the CRM allows an automatic message to this person. */
export async function checkContact(
  supabase: Client,
  workspaceId: string,
  conversationId: string
): Promise<ContactVerdict> {
  const config = crmConfig(workspaceId);
  if (!config) return "allowed";
  if (Date.now() < unavailableUntil) return "unavailable";
  const chat = await loadChat(supabase, conversationId);
  if (!chat) return "allowed"; // Not an Instagram contact: outside this connection
  const answer = await ask(
    config,
    { v: 1, type: "CONTACT_CHECK", requestId: crypto.randomUUID(), identity: chat.identity },
    CHECK_TIMEOUT_MS
  );
  if (answer.kind === "ok" && typeof answer.body.allowed === "boolean") {
    return answer.body.allowed ? "allowed" : "blocked";
  }
  console.error("CRM contact check gave no answer:", answer.kind === "ok" ? "unclear" : answer.message);
  if (answer.kind === "unavailable") unavailableUntil = Date.now() + COOL_OFF_MS;
  return "unavailable";
}

export const resetCrmCoolOff = () => {
  unavailableUntil = 0;
};

// ── Queueing ─────────────────────────────────────────────────────────────────

export interface LeadSource {
  kind: "TEAMMATE" | "FLOW";
  teammateEmail: string | null;
  flowName: string | null;
}

export type QueueResult = { queued: true; id: string } | { queued: false; reason: string };

async function enqueue(
  supabase: Client,
  row: { workspaceId: string; conversationId: string; type: RequestType; payload: Json }
): Promise<QueueResult> {
  const { data, error } = await supabase
    .from("crm_outbox")
    .insert({
      workspace_id: row.workspaceId,
      conversation_id: row.conversationId,
      type: row.type,
      payload: row.payload,
    })
    .select("id")
    .single();
  if (error?.code === "23505") return { queued: false, reason: "It is already on its way to the CRM" };
  if (error || !data) throw new Error(`CRM request could not be saved: ${error?.message}`);
  return { queued: true, id: data.id };
}

/** Puts a chat's contact in line for the CRM. Needs the service client. */
export async function queueLead(
  supabase: Client,
  { workspaceId, conversationId, source, note }: {
    workspaceId: string;
    conversationId: string;
    source: LeadSource;
    note?: string | null;
  }
): Promise<QueueResult> {
  if (!crmConfig(workspaceId)) return { queued: false, reason: "The CRM is not connected" };
  if (!(await loadChat(supabase, conversationId))) {
    return { queued: false, reason: "Only Instagram contacts can be sent to the CRM" };
  }
  return enqueue(supabase, {
    workspaceId,
    conversationId,
    type: "LEAD_SEND",
    payload: { source, note: note?.trim().slice(0, 2000) || null } as unknown as Json,
  });
}

/**
 * Tells the CRM that a linked contact opted out or back in. Called after
 * ZernFlow has applied it, so a problem here must not undo or delay that.
 */
export async function reportPreference(
  supabase: Client,
  { workspaceId, contactId, optedOut }: { workspaceId: string; contactId: string; optedOut: boolean }
) {
  if (!crmConfig(workspaceId)) return;
  try {
    const { data: chats, error } = await supabase
      .from("conversations")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("contact_id", contactId);
    if (error) throw new Error(error.message);
    if (!chats?.length) return;
    const { data: links, error: linkError } = await supabase
      .from("crm_links")
      .select("conversation_id")
      .in("conversation_id", chats.map((c) => c.id));
    if (linkError) throw new Error(linkError.message);
    for (const link of links ?? []) {
      await enqueue(supabase, {
        workspaceId,
        conversationId: link.conversation_id,
        type: "MARKETING_PREFERENCE",
        payload: { optedOut, at: new Date().toISOString() },
      });
    }
  } catch (err) {
    console.error("Opt-out could not be queued for the CRM:", err);
  }
}

const QUIET_MS = 6 * 3_600_000;

/** Queues a fresh summary for linked chats that went quiet after new messages. */
async function queueSummaries(supabase: Client, workspaceId: string) {
  const { data, error } = await supabase
    .from("crm_links")
    .select("conversation_id, summarized_at, conversations!inner(last_message_at)")
    .eq("workspace_id", workspaceId)
    .lte("conversations.last_message_at", new Date(Date.now() - QUIET_MS).toISOString())
    .gte("conversations.last_message_at", new Date(Date.now() - 7 * 86_400_000).toISOString())
    .order("summarized_at")
    .limit(500);
  if (error) throw new Error(error.message);
  for (const link of data ?? []) {
    const last = (link.conversations as unknown as { last_message_at: string }).last_message_at;
    if (Date.parse(last) <= Date.parse(link.summarized_at)) continue;
    await enqueue(supabase, {
      workspaceId,
      conversationId: link.conversation_id,
      type: "CONVERSATION_SUMMARY",
      payload: {},
    });
  }
}

// ── Building a request ───────────────────────────────────────────────────────

const appUrl = () =>
  (
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "")
  ).replace(/\/$/, "");

const HISTORY_LIMIT = 100;

async function describeConversation(supabase: Client, chat: Chat) {
  const { conversation } = chat;
  const { data: workspace } = await supabase
    .from("workspaces")
    .select("late_api_key_encrypted, ai_api_key")
    .eq("id", conversation.workspace_id)
    .single();

  let history: HistoryMessage[] = [];
  if (workspace?.late_api_key_encrypted && conversation.late_conversation_id) {
    history = await loadHistory({
      apiKey: workspace.late_api_key_encrypted,
      accountId: chat.identity.accountRef,
      lateConversationId: conversation.late_conversation_id,
      limit: HISTORY_LIMIT,
    }).catch((err) => {
      console.error("Chat could not be read for the CRM summary:", err);
      return [];
    });
  }

  const count = history.length === HISTORY_LIMIT ? `${HISTORY_LIMIT} or more` : history.length;
  let summary = history.length ? `Instagram chat, ${count} messages.` : "Instagram chat.";
  try {
    summary = (await summarizeChat({ apiKey: workspace?.ai_api_key, history })) ?? summary;
  } catch (err) {
    console.error("AI summary for the CRM failed, sending a plain one:", err);
  }

  return {
    ref: conversation.id,
    url: `${appUrl()}/dashboard/inbox?conversation=${conversation.id}`,
    // Only a complete history shows who really wrote first.
    direction:
      history.length === 0 || history.length === HISTORY_LIMIT
        ? null
        : history[0].direction === "inbound"
          ? "INBOUND"
          : "OUTBOUND",
    summary,
    lastMessageAt: conversation.last_message_at,
  };
}

const FIELD_SLUGS = {
  businessName: ["business_name", "business", "company", "company_name", "studio", "studio_name"],
  email: ["email", "lead_email", "email_address"],
  phone: ["phone", "phone_number", "mobile", "whatsapp"],
  country: ["country"],
};

async function describePerson(supabase: Client, chat: Chat) {
  const [{ data: contact, error }, { data: fields }] = await Promise.all([
    supabase
      .from("contacts")
      .select("display_name, email, is_subscribed")
      .eq("id", chat.conversation.contact_id)
      .single(),
    supabase
      .from("contact_custom_fields")
      .select("value, custom_field_definitions(slug)")
      .eq("contact_id", chat.conversation.contact_id),
  ]);
  if (error || !contact) throw new Error(`contact could not be loaded: ${error?.message}`);
  const values = new Map(
    (fields ?? []).map((f) => [
      (f.custom_field_definitions as unknown as { slug: string } | null)?.slug,
      f.value?.trim(),
    ])
  );
  const pick = (slugs: string[]) => slugs.map((s) => values.get(s)).find(Boolean) ?? null;
  return {
    marketingOptOut: !contact.is_subscribed,
    person: {
      name: contact.display_name?.trim() || chat.identity.handle || "Instagram contact",
      businessName: pick(FIELD_SLUGS.businessName),
      email: contact.email || pick(FIELD_SLUGS.email),
      phone: pick(FIELD_SLUGS.phone),
      country: pick(FIELD_SLUGS.country),
    },
  };
}

async function buildRequest(supabase: Client, row: OutboxRow): Promise<Record<string, any> | null> {
  const chat = await loadChat(supabase, row.conversation_id);
  if (!chat) return null;
  const payload = row.payload as Record<string, any>;
  const base = { v: 1, type: row.type, requestId: row.id, identity: chat.identity };
  switch (row.type) {
    case "LEAD_SEND":
      return {
        ...base,
        ...(await describePerson(supabase, chat)),
        source: payload.source,
        note: payload.note ?? null,
        conversation: await describeConversation(supabase, chat),
      };
    case "CONVERSATION_SUMMARY":
      return { ...base, conversation: await describeConversation(supabase, chat) };
    case "MARKETING_PREFERENCE":
      return { ...base, channel: "INSTAGRAM", optedOut: payload.optedOut, at: payload.at };
  }
}

// ── Delivery ─────────────────────────────────────────────────────────────────

/** Minutes until the next try; about three days in all. */
const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 720, 720, 720, 720];
const CLAIM_MS = 5 * 60_000;

export type Delivery = { status: "sent" } | { status: "waiting" | "failed"; error: string };

/** Delivers one request, or null if another run has it. */
export async function deliver(supabase: Client, row: OutboxRow): Promise<Delivery | null> {
  const config = crmConfig(row.workspace_id);
  if (!config) return null;

  // Taking it moves the next try ahead, so a run that dies frees it by itself.
  const { data: claimed, error: claimError } = await supabase
    .from("crm_outbox")
    .update({
      attempts: row.attempts + 1,
      next_attempt_at: new Date(Date.now() + CLAIM_MS).toISOString(),
    })
    .eq("id", row.id)
    .eq("status", "pending")
    .eq("attempts", row.attempts)
    .select("id");
  if (claimError) throw new Error(claimError.message);
  if (!claimed?.length) return null;

  const finish = async (values: Database["public"]["Tables"]["crm_outbox"]["Update"]) => {
    const { error } = await supabase.from("crm_outbox").update(values).eq("id", row.id);
    if (error) throw new Error(error.message);
  };

  // A repeat has to say exactly what the first try said, so the body is kept.
  let body = (row.payload as Record<string, any>).body as Record<string, any> | undefined;
  const builtAt = new Date().toISOString();
  try {
    if (!body) {
      const built = await buildRequest(supabase, row);
      if (!built) {
        await finish({ status: "failed", payload: {}, last_error: "The Instagram contact is gone" });
        return { status: "failed", error: "The Instagram contact is gone" };
      }
      body = { ...built };
      await finish({
        payload: { ...(row.payload as object), body, builtAt } as unknown as Json,
      });
    }
  } catch (err) {
    return retryLater(err instanceof Error ? err.message : String(err));
  }

  const summarizedAt = (row.payload as Record<string, any>).builtAt ?? builtAt;
  // Also after giving up, or the scheduler would queue the same summary forever.
  const closeSummary = async () => {
    if (row.type !== "CONVERSATION_SUMMARY") return;
    const { error } = await supabase
      .from("crm_links")
      .update({ summarized_at: summarizedAt })
      .eq("conversation_id", row.conversation_id);
    if (error) throw new Error(error.message);
  };

  const answer = await ask(config, body, 15_000);
  if (answer.kind === "unavailable") return retryLater(`CRM: ${answer.message}`);

  if (answer.kind === "refused") {
    if (answer.code === "ERASED" || answer.code === "NOT_LINKED") {
      await supabase.from("crm_links").delete().eq("conversation_id", row.conversation_id);
    }
    const error =
      answer.code === "ERASED"
        ? "This person asked for their data to be erased, so the CRM does not accept them"
        : answer.message;
    await closeSummary();
    await finish({ status: "failed", payload: {}, last_error: error });
    return { status: "failed", error };
  }

  if (row.type === "LEAD_SEND") {
    if (!answer.body.leadId) return retryLater("CRM: the answer had no lead id");
    const url = answer.body.leadUrl;
    const { error } = await supabase.from("crm_links").upsert(
      {
        conversation_id: row.conversation_id,
        workspace_id: row.workspace_id,
        lead_id: String(answer.body.leadId),
        lead_url: typeof url === "string" && url.startsWith("https://") ? url : null,
        summarized_at: summarizedAt,
      },
      { onConflict: "conversation_id" }
    );
    if (error) return retryLater(error.message);
    await reportLatePreference(supabase, row, !!body.marketingOptOut);
  } else {
    await closeSummary();
  }
  // Delivered: the contact's data has no reason to stay here.
  await finish({ status: "sent", payload: {}, last_error: null });
  return { status: "sent" };

  async function retryLater(error: string): Promise<Delivery> {
    const minutes = RETRY_MINUTES[row.attempts];
    if (minutes === undefined) {
      if (row.type === "CONVERSATION_SUMMARY") {
        await supabase
          .from("crm_links")
          .update({ summarized_at: new Date().toISOString() })
          .eq("conversation_id", row.conversation_id);
      }
      await finish({ status: "failed", payload: {}, last_error: error });
      return { status: "failed", error };
    }
    await finish({
      next_attempt_at: new Date(Date.now() + minutes * 60_000).toISOString(),
      last_error: error,
    });
    return { status: "waiting", error };
  }
}

/** Someone who wrote STOP while their lead was still on its way was not linked yet. */
async function reportLatePreference(supabase: Client, row: OutboxRow, sentOptOut: boolean) {
  const { data: conversation } = await supabase
    .from("conversations")
    .select("contact_id")
    .eq("id", row.conversation_id)
    .single();
  if (!conversation) return;
  const { data: contact } = await supabase
    .from("contacts")
    .select("is_subscribed")
    .eq("id", conversation.contact_id)
    .single();
  if (contact && !contact.is_subscribed !== sentOptOut) {
    await reportPreference(supabase, {
      workspaceId: row.workspace_id,
      contactId: conversation.contact_id,
      optedOut: !contact.is_subscribed,
    });
  }
}

/** Called by the scheduler: new summaries, then everything that is due. */
export async function processCrmOutbox(supabase: Client, deadline: number) {
  const workspaceId = process.env.CRM_WORKSPACE_ID?.trim();
  if (!workspaceId || !crmConfig(workspaceId)) return { delivered: 0 };
  await queueSummaries(supabase, workspaceId);
  let delivered = 0;
  while (Date.now() < deadline) {
    const { data, error } = await supabase
      .from("crm_outbox")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("status", "pending")
      .lte("next_attempt_at", new Date().toISOString())
      .order("next_attempt_at")
      .limit(1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    const result = await deliver(supabase, data[0]);
    if (result?.status === "sent") delivered++;
    // No answer: the rest would only wait for the same.
    if (result?.status === "waiting") break;
  }
  return { delivered };
}
