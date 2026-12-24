/**
 * The only place automatic messages leave ZernFlow.
 *
 * Flows, AI replies, sequences and broadcasts all go through sendMessage(),
 * so "a person has taken over", "this contact opted out" and Meta's 24-hour
 * rule are checked right before every single send, not only when a run starts.
 * It is also the only file that knows which provider delivers the message.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Platform } from "@/lib/types/database";
import { createZernioClient, type Zernio } from "@/lib/zernio-client";
import { adaptMessage } from "@/lib/flow-engine/platform-adapter";
import { isAutomationPaused } from "@/lib/automation-state";
import { messagePreview } from "@/lib/message-preview";
import { checkContact } from "@/lib/crm";
import type { MessageItem } from "@/lib/flow-engine/types";

export type SendRefusal =
  | "automation_off"
  | "paused"
  | "unsubscribed"
  | "outside_window"
  | "channel_inactive"
  | "not_configured"
  | "no_conversation"
  | "empty_message"
  | "crm_blocked"
  | "crm_unavailable";

export type SendResult =
  | { status: "sent"; messageId: string | null }
  | { status: "refused"; reason: SendRefusal; error: string }
  | { status: "failed"; error: string };

export const REFUSAL_TEXT: Record<SendRefusal, string> = {
  automation_off: "Automation is switched off in Settings",
  paused: "Automation is paused for this conversation",
  unsubscribed: "The contact opted out",
  outside_window: "More than 24 hours since the contact's last message",
  channel_inactive: "The channel is disconnected or switched off",
  not_configured: "No Zernio API key is configured",
  no_conversation: "The contact has not started a conversation yet",
  empty_message: "The message is empty",
  crm_blocked: "The CRM says not to contact this person",
  crm_unavailable: "The CRM could not be asked whether this person may be contacted",
};

export interface SendRequest {
  conversationId: string;
  content: MessageItem;
  /**
   * reply: answers something the contact just did.
   * unprompted: sent later on our own initiative (delays, sequences, broadcasts).
   */
  kind: "reply" | "unprompted";
  flowId?: string;
  nodeId?: string;
  /** Deliver as the one private reply Meta allows per comment. */
  comment?: { commentId: string; postId: string };
}

const WINDOW_MS = 24 * 3_600_000;
/** Platforms where free-form messages are only allowed within 24h of the contact's last one. */
const WINDOWED: Platform[] = ["instagram", "facebook", "whatsapp"];

/** Per-message text limits. Instagram counts UTF-8 bytes. */
const TEXT_LIMITS: Partial<Record<Platform, number>> = {
  instagram: 1000,
  facebook: 2000,
  whatsapp: 4096,
  telegram: 4096,
};

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** Splits long text at paragraph, sentence or word ends so no part exceeds `limit` bytes. */
export function splitText(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (byteLength(rest) > limit) {
    let end = 0;
    let bytes = 0;
    for (const char of rest) {
      bytes += byteLength(char);
      if (bytes > limit) break;
      end += char.length;
    }
    const chunk = rest.slice(0, end);
    const breaks = ["\n\n", "\n", ". ", "! ", "? ", " "].map((b) => {
      const at = chunk.lastIndexOf(b);
      return at > end / 2 ? at + (b.trim() ? 1 : 0) : -1;
    });
    const cut = breaks.find((b) => b > 0) ?? end;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

interface Target {
  workspaceId: string;
  contactId: string;
  platform: Platform;
  accountId: string;
  apiKey: string;
  conversationId: string | null;
}

/** Loads the current state fresh: a teammate may have replied a second ago. */
async function resolveTarget(
  supabase: SupabaseClient<Database>,
  request: SendRequest
): Promise<Target | { refusal: SendRefusal }> {
  const { data: conversation, error } = await supabase
    .from("conversations")
    .select("*")
    .eq("id", request.conversationId)
    .single();
  if (error && error.code !== "PGRST116") {
    throw new Error(`conversation could not be loaded: ${error.message}`);
  }
  if (!conversation) return { refusal: "no_conversation" };

  const [{ data: workspace }, { data: channel }, { data: contact }] = await Promise.all([
    supabase
      .from("workspaces")
      .select("late_api_key_encrypted, automation_enabled")
      .eq("id", conversation.workspace_id)
      .single(),
    supabase
      .from("channels")
      .select("late_account_id, platform, is_active")
      .eq("id", conversation.channel_id)
      .single(),
    supabase
      .from("contacts")
      .select("is_subscribed, last_interaction_at")
      .eq("id", conversation.contact_id)
      .single(),
  ]);

  // Anything we could not read counts as "do not send".
  if (!workspace?.late_api_key_encrypted) return { refusal: "not_configured" };
  if (workspace.automation_enabled !== true) return { refusal: "automation_off" };
  if (!channel?.is_active) return { refusal: "channel_inactive" };
  if (isAutomationPaused(conversation)) return { refusal: "paused" };
  if (request.kind === "unprompted" && !contact?.is_subscribed) return { refusal: "unsubscribed" };

  const platform = channel.platform as Platform;
  if (!request.comment) {
    if (!conversation.late_conversation_id) return { refusal: "no_conversation" };
    const lastInbound = conversation.last_inbound_at ?? contact?.last_interaction_at;
    const windowOpen = !!lastInbound && Date.now() - new Date(lastInbound).getTime() < WINDOW_MS;
    if (WINDOWED.includes(platform) && !windowOpen) return { refusal: "outside_window" };
  }

  // Last, so the CRM is only asked about messages that would really go out.
  if (request.kind === "unprompted") {
    const verdict = await checkContact(supabase, conversation.workspace_id, conversation.id);
    if (verdict === "blocked") return { refusal: "crm_blocked" };
    if (verdict === "unavailable") return { refusal: "crm_unavailable" };
  }

  return {
    workspaceId: conversation.workspace_id,
    contactId: conversation.contact_id,
    platform,
    accountId: channel.late_account_id,
    apiKey: workspace.late_api_key_encrypted,
    conversationId: conversation.late_conversation_id,
  };
}

/**
 * Whether a later message has to wait because the CRM can't be asked. Once the
 * 24-hour window closes this turns false: there is nothing left to wait for.
 */
export async function isWaitingForCrm(supabase: SupabaseClient<Database>, conversationId: string) {
  const target = await resolveTarget(supabase, {
    conversationId,
    content: {},
    kind: "unprompted",
  });
  return "refusal" in target && target.refusal === "crm_unavailable";
}

type SendBody = NonNullable<Parameters<Zernio["messages"]["sendInboxMessage"]>[0]["body"]>;

export async function sendMessage(
  supabase: SupabaseClient<Database>,
  request: SendRequest
): Promise<SendResult> {
  const target = await resolveTarget(supabase, request);
  if ("refusal" in target) return refuse(target.refusal);

  const { content } = request;
  const adapted = adaptMessage(content, target.platform);
  const mediaUrl = (content.mediaUrl || content.imageUrl)?.trim();
  const mediaType = content.mediaType || "image";
  const text = adapted.text.trim();
  if (!text && !mediaUrl && !adapted.template) return refuse("empty_message");

  const zernio = createZernioClient(target.apiKey);

  if (request.comment) {
    // A carousel can't travel in a private reply, so it becomes a text list.
    const body = text || adaptMessage({ carousel: content.carousel }, "twitter").text.trim();
    if (!body) return refuse("empty_message");
    return deliver(supabase, request, target, body, null, async () => {
      const response = await zernio.comments.sendPrivateReplyToComment({
        path: request.comment!,
        body: {
          accountId: target.accountId,
          message: splitText(body, TEXT_LIMITS[target.platform] ?? 1000)[0],
          ...(adapted.buttons?.length
            ? { buttons: adapted.buttons as never }
            : adapted.quickReplies?.length
              ? { quickReplies: adapted.quickReplies }
              : {}),
        },
      });
      return response.data?.messageId ?? null;
    });
  }

  const limit = TEXT_LIMITS[target.platform];
  const texts = limit ? splitText(text, limit) : [text];
  // Meta drops text that travels with a carousel, so it goes first on its own.
  const pieces: Array<{ text: string; rich: boolean }> = texts.map((t, i) => ({
    text: t,
    rich: i === texts.length - 1 && !adapted.template,
  }));
  if (adapted.template || pieces.length === 0) pieces.push({ text: "", rich: true });

  let result: SendResult = { status: "sent", messageId: null };
  for (const piece of pieces) {
    const media = piece.rich && !adapted.template ? mediaUrl : undefined;
    const body: SendBody = {
      accountId: target.accountId,
      ...(piece.text ? { message: piece.text } : {}),
      ...(media ? { attachmentUrl: media, attachmentType: mediaType } : {}),
      ...(piece.rich
        ? {
            ...(adapted.buttons?.length ? { buttons: adapted.buttons } : {}),
            ...(adapted.quickReplies?.length ? { quickReplies: adapted.quickReplies } : {}),
            ...(adapted.template ? { template: adapted.template } : {}),
            ...(adapted.replyMarkup ? { replyMarkup: adapted.replyMarkup } : {}),
          }
        : {}),
    } as SendBody;
    const attachments = media
      ? [{ type: mediaType, url: media }]
      : piece.rich && adapted.template
        ? [{ type: "carousel" }]
        : null;
    result = await deliver(supabase, request, target, piece.text, attachments, async () => {
      const response = await zernio.messages.sendInboxMessage({
        path: { conversationId: target.conversationId! },
        body,
      });
      return response.data?.data?.messageId ?? null;
    });
    if (result.status !== "sent") return result;
  }
  return result;
}

const refuse = (reason: SendRefusal): SendResult => ({
  status: "refused",
  reason,
  error: REFUSAL_TEXT[reason],
});

/**
 * Logs the message before sending it. Zernio reports every outgoing message
 * back to us, and this row is how that echo is recognised as the bot's own
 * instead of a teammate's reply, even when the echo arrives first.
 */
async function deliver(
  supabase: SupabaseClient<Database>,
  request: Pick<SendRequest, "conversationId" | "flowId" | "nodeId"> & { userId?: string },
  target: Pick<Target, "workspaceId" | "contactId">,
  text: string,
  attachments: Json | null,
  send: () => Promise<string | null>
): Promise<SendResult> {
  const { data: row } = await supabase
    .from("messages")
    .insert({
      conversation_id: request.conversationId,
      direction: "outbound",
      text: text || null,
      attachments,
      sent_by_flow_id: request.flowId ?? null,
      sent_by_node_id: request.nodeId ?? null,
      sent_by_user_id: request.userId ?? null,
      status: "pending",
    })
    .select("id")
    .single();

  const log = (event_type: string, metadata: Json | null = null) =>
    supabase.from("analytics_events").insert({
      workspace_id: target.workspaceId,
      flow_id: request.flowId ?? null,
      contact_id: target.contactId,
      event_type,
      metadata,
    });

  try {
    const messageId = await send();
    if (row) {
      await supabase
        .from("messages")
        .update({ status: "sent", platform_message_id: messageId })
        .eq("id", row.id);
    }
    await supabase
      .from("conversations")
      .update({
        last_message_at: new Date().toISOString(),
        last_message_preview: messagePreview(text) || "[Attachment]",
      })
      .eq("id", request.conversationId);
    await log("message_sent");
    return { status: "sent", messageId };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("Failed to send message:", error);
    if (row) await supabase.from("messages").update({ status: "failed" }).eq("id", row.id);
    await log("message_failed", { error });
    return { status: "failed", error };
  }
}

/**
 * Sends what a teammate typed in the inbox. None of the automation rules
 * apply, except that the platform itself may refuse the message.
 */
export async function sendAsTeammate(
  supabase: SupabaseClient<Database>,
  { conversationId, text, userId }: { conversationId: string; text: string; userId: string }
): Promise<SendResult> {
  const { data } = await supabase
    .from("conversations")
    .select(
      "workspace_id, contact_id, late_conversation_id, workspaces(late_api_key_encrypted), channels(late_account_id, platform)"
    )
    .eq("id", conversationId)
    .single();
  const workspace = data?.workspaces as unknown as { late_api_key_encrypted: string | null } | null;
  const channel = data?.channels as unknown as {
    late_account_id: string;
    platform: Platform;
  } | null;
  if (!data?.late_conversation_id || !channel) return refuse("no_conversation");
  if (!workspace?.late_api_key_encrypted) return refuse("not_configured");
  if (!text.trim()) return refuse("empty_message");

  const zernio = createZernioClient(workspace.late_api_key_encrypted);
  const lateConversationId = data.late_conversation_id;
  let result: SendResult = refuse("empty_message");
  for (const part of splitText(text, TEXT_LIMITS[channel.platform] ?? 10_000)) {
    result = await deliver(
      supabase,
      { conversationId, userId },
      { workspaceId: data.workspace_id, contactId: data.contact_id },
      part,
      null,
      async () => {
        const response = await zernio.messages.sendInboxMessage({
          path: { conversationId: lateConversationId },
          body: { accountId: channel.late_account_id, message: part },
        });
        return response.data?.data?.messageId ?? null;
      }
    );
    if (result.status !== "sent") break;
  }
  return result;
}

/** Posts a public reply under a comment. */
export async function replyToComment(
  supabase: SupabaseClient<Database>,
  {
    workspaceId,
    channelId,
    commentId,
    postId,
    text,
  }: { workspaceId: string; channelId: string; commentId: string; postId: string; text: string }
): Promise<boolean> {
  const [{ data: workspace }, { data: channel }] = await Promise.all([
    supabase
      .from("workspaces")
      .select("late_api_key_encrypted, automation_enabled")
      .eq("id", workspaceId)
      .single(),
    supabase.from("channels").select("late_account_id, is_active").eq("id", channelId).single(),
  ]);
  if (!workspace?.late_api_key_encrypted || !workspace.automation_enabled) return false;
  if (!channel?.is_active || !text.trim()) return false;
  try {
    await createZernioClient(workspace.late_api_key_encrypted).comments.replyToInboxPost({
      path: { postId },
      body: { accountId: channel.late_account_id, message: text.trim(), commentId },
    });
    return true;
  } catch (err) {
    console.error("Failed to post comment reply:", err);
    return false;
  }
}

/** One of several reply texts (one per line), so a post isn't filled with identical comments. */
export function pickVariant(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[Math.floor(Math.random() * lines.length)] ?? "";
}
