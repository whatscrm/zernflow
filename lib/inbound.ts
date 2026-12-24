/** What happens when a contact writes: contact, conversation, then automation. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { FlowExecutionContext, IncomingMessage } from "@/lib/flow-engine/types";
import { continueWithReply, executeFlow, startFromButton } from "@/lib/flow-engine/engine";
import { matchTrigger, triggerConfig } from "@/lib/flow-engine/trigger-matcher";
import { matchGlobalKeyword } from "@/lib/keywords";
import { isAutomationPaused } from "@/lib/automation-state";
import { pauseForHumanReply, requestHuman, stopActiveSessions } from "@/lib/conversation-control";
import { loadHistory } from "@/lib/conversation-history";
import { upsertContactForSender } from "@/lib/inbox-sync";
import { reportPreference } from "@/lib/crm";
import { messagePreview } from "@/lib/message-preview";

type Client = SupabaseClient<Database>;
type Channel = Database["public"]["Tables"]["channels"]["Row"];
type Conversation = Database["public"]["Tables"]["conversations"]["Row"];

export interface InboundEvent {
  message: IncomingMessage;
  sender: { id: string; name?: string | null; username?: string | null; picture?: string | null };
  /** Zernio's conversation id */
  lateConversationId: string;
  preview: string;
  isFollower?: boolean;
}

/** Automatic runs one contact may start within RUN_WINDOW_MS before we assume a bot loop. */
const MAX_RUNS = 15;
const RUN_WINDOW_MS = 10 * 60_000;
/** A flow that acted this recently is still talking; don't let a catch-all interrupt it. */
const BUSY_MS = 2 * 60_000;

export type InboundOutcome =
  | "ignored"
  | "no_match"
  | "paused"
  | "automation_off"
  | "loop_guard"
  | "keyword"
  | "continued"
  | "started";

export async function handleInboundMessage(
  supabase: Client,
  channel: Channel,
  event: InboundEvent
): Promise<InboundOutcome> {
  const { message, sender } = event;
  const now = new Date().toISOString();

  const contact = await upsertContactForSender({
    supabase,
    channel,
    senderId: sender.id,
    senderName: sender.name || sender.username || sender.id,
    senderPicture: sender.picture || null,
    senderUsername: sender.username || null,
    interactionAt: now,
  });
  if (!contact) throw new Error("contact could not be saved");

  const { data: conversation, error } = await supabase
    .from("conversations")
    .upsert(
      {
        workspace_id: channel.workspace_id,
        channel_id: channel.id,
        contact_id: contact.contactId,
        platform: channel.platform,
        late_conversation_id: event.lateConversationId,
        status: "open",
        last_message_at: now,
        last_inbound_at: now,
        last_message_preview: event.preview,
      },
      { onConflict: "channel_id,contact_id" }
    )
    .select("*")
    .single();
  if (error || !conversation) {
    throw new Error(`conversation could not be saved: ${error?.message}`);
  }
  await supabase.rpc("increment_unread", { conv_id: conversation.id, preview: event.preview });

  return runAutomation(supabase, channel, conversation, event);
}

async function runAutomation(
  supabase: Client,
  channel: Channel,
  conversation: Conversation,
  { message, isFollower }: InboundEvent
): Promise<InboundOutcome> {
  const contactId = conversation.contact_id;
  const [{ data: workspace }, { data: contact }] = await Promise.all([
    supabase
      .from("workspaces")
      .select("global_keywords, automation_enabled, late_api_key_encrypted")
      .eq("id", channel.workspace_id)
      .single(),
    supabase.from("contacts").select("is_subscribed").eq("id", contactId).single(),
  ]);
  if (!workspace || !contact) return "ignored";

  // Opting out always works, whatever state the conversation is in.
  const control = matchGlobalKeyword(
    message.text,
    workspace.global_keywords,
    contact.is_subscribed
  );
  if (control === "unsubscribe" || control === "subscribe") {
    await supabase
      .from("contacts")
      .update({ is_subscribed: control === "subscribe" })
      .eq("id", contactId);
    if (control === "unsubscribe") {
      await stopActiveSessions(supabase, { contactId });
      await supabase
        .from("sequence_enrollments")
        .update({ status: "cancelled" })
        .eq("contact_id", contactId)
        .eq("status", "active");
    }
    await reportPreference(supabase, {
      workspaceId: channel.workspace_id,
      contactId,
      optedOut: control === "unsubscribe",
    });
    return "keyword";
  }

  if (!workspace.automation_enabled) return "automation_off";
  if (isAutomationPaused(conversation)) return "paused";
  if (conversation.is_automation_paused) {
    // The timed pause ran out; clear it so the inbox shows the bot as active.
    await supabase
      .from("conversations")
      .update({ is_automation_paused: false, automation_paused_until: null })
      .eq("id", conversation.id);
  }

  if (control === "human") {
    await requestHuman(supabase, conversation.id, {
      note: "The contact asked for a person.",
      pause: true,
    });
    await stopActiveSessions(supabase, { contactId, channelId: channel.id });
    return "keyword";
  }

  const runs = await countRecentRuns(supabase, channel.workspace_id, contactId);
  if (runs >= MAX_RUNS) {
    console.warn(`Contact ${contactId} started ${runs} flows in 10 minutes; pausing automation`);
    await requestHuman(supabase, conversation.id, {
      note: "Too many automatic replies in a short time. The other side may be a bot.",
      pause: true,
    });
    return "loop_guard";
  }

  const context: Omit<FlowExecutionContext, "flowId" | "triggerId"> = {
    channelId: channel.id,
    contactId,
    conversationId: conversation.id,
    workspaceId: channel.workspace_id,
    incomingMessage: message,
    platform: channel.platform,
    isFollower,
  };

  if (await continueWithReply(supabase, context)) return "continued";
  if (await startFromButton(supabase, context)) return "started";

  const trigger = await matchTrigger(supabase, {
    channelId: channel.id,
    workspaceId: channel.workspace_id,
    contactId,
    message,
    allowUnprompted: contact.is_subscribed && !(await isFlowBusy(supabase, contactId, channel.id)),
    isFirstMessage: () => isNewConversation(channel, conversation, workspace.late_api_key_encrypted),
  });
  if (!trigger) return "no_match";

  const result = await executeFlow(
    supabase,
    {
      ...context,
      triggerId: trigger.id,
      flowId: trigger.flow_id,
      entryNodeId: triggerConfig(trigger).nodeId,
    },
    { triggerType: trigger.type }
  );
  return result.handled ? "started" : "no_match";
}

async function countRecentRuns(supabase: Client, workspaceId: string, contactId: string) {
  const { count } = await supabase
    .from("analytics_events")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("contact_id", contactId)
    .eq("event_type", "flow_started")
    .gte("created_at", new Date(Date.now() - RUN_WINDOW_MS).toISOString());
  return count ?? 0;
}

async function isFlowBusy(supabase: Client, contactId: string, channelId: string) {
  const { count, error } = await supabase
    .from("flow_sessions")
    .select("id", { count: "exact", head: true })
    .eq("contact_id", contactId)
    .eq("channel_id", channelId)
    .eq("status", "active")
    .gte("updated_at", new Date(Date.now() - BUSY_MS).toISOString());
  return !!error || (count ?? 0) > 0;
}

/**
 * Whether this really is the first message ever exchanged with this person.
 * ZernFlow may have been connected long after the chat began, so the answer
 * comes from the conversation itself. If that can't be read: not new.
 */
async function isNewConversation(
  channel: Channel,
  conversation: Conversation,
  apiKey: string | null
): Promise<boolean> {
  if (!apiKey || !conversation.late_conversation_id) return false;
  try {
    const history = await loadHistory({
      apiKey,
      accountId: channel.late_account_id,
      lateConversationId: conversation.late_conversation_id,
      limit: 5,
    });
    return history.length <= 1;
  } catch (err) {
    console.error("Could not check the conversation history:", err);
    return false;
  }
}

// ── Messages sent from our side ──────────────────────────────────────────────

const ECHO_WINDOW_MS = 3 * 60_000;

/**
 * Zernio reports every outgoing message. One that ZernFlow did not send was
 * typed by a person in the Instagram app or in Zernio, so the bot steps back.
 */
export async function handleOutgoingMessage(
  supabase: Client,
  channel: Channel,
  event: { messageIds: string[]; text: string | null; lateConversationId: string }
): Promise<"own" | "human" | "unknown_conversation"> {
  const { data: conversation } = await supabase
    .from("conversations")
    .select("id")
    .eq("channel_id", channel.id)
    .eq("late_conversation_id", event.lateConversationId)
    .limit(1)
    .maybeSingle();
  if (!conversation) return "unknown_conversation";

  const { data: recent, error } = await supabase
    .from("messages")
    .select("platform_message_id, text, attachments, status, created_at")
    .eq("conversation_id", conversation.id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`sent messages could not be checked: ${error.message}`);
  if ((recent ?? []).some((m) => isEchoOf(m, event))) return "own";

  await pauseForHumanReply(supabase, conversation.id);
  await supabase
    .from("conversations")
    .update({
      last_message_at: new Date().toISOString(),
      last_message_preview: messagePreview(event.text) || "[Attachment]",
    })
    .eq("id", conversation.id);
  return "human";
}

const squash = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

export function isEchoOf(
  sent: {
    platform_message_id: string | null;
    text: string | null;
    attachments: unknown;
    created_at: string;
  },
  echo: { messageIds: string[]; text: string | null },
  now = Date.now()
): boolean {
  if (sent.platform_message_id && echo.messageIds.includes(sent.platform_message_id)) return true;
  // The echo can overtake the response that carries the id.
  if (now - new Date(sent.created_at).getTime() > ECHO_WINDOW_MS) return false;
  // Pictures and cards come back without (or with rewritten) text.
  return squash(sent.text) === squash(echo.text) || (!!sent.attachments && !squash(echo.text));
}
