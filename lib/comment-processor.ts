import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import { executeFlow } from "@/lib/flow-engine/engine";
import { matchCommentTrigger, triggerConfig } from "@/lib/flow-engine/trigger-matcher";
import { interpolate } from "@/lib/flow-engine/variables";
import { pickVariant, replyToComment } from "@/lib/outbound";
import { upsertContactForSender } from "@/lib/inbox-sync";

type Channel = Database["public"]["Tables"]["channels"]["Row"];
type Trigger = Database["public"]["Tables"]["triggers"]["Row"];

export interface IncomingComment {
  id: string;
  postId: string;
  platformPostId?: string;
  text: string;
  author: { id?: string; name?: string; username?: string };
  isReply?: boolean;
}

/** Someone commenting again on the same post does not get the same DM again this soon. */
const REPEAT_WINDOW_MS = 24 * 3_600_000;

export async function getActiveCommentTriggers(
  supabase: SupabaseClient<Database>,
  { channelId, workspaceId }: { channelId: string; workspaceId: string },
): Promise<Trigger[]> {
  // Null channel_id means workspace-wide, NOT global — pin to the channel's
  // workspace so one tenant's triggers never run on another tenant's channels.
  const { data: triggers } = await supabase
    .from("triggers")
    .select("*, flows!inner(status, workspace_id)")
    .eq("type", "comment_keyword")
    .or(`channel_id.eq.${channelId},channel_id.is.null`)
    .eq("is_active", true)
    .eq("flows.status", "published")
    .eq("flows.workspace_id", workspaceId)
    .order("priority", { ascending: false });

  return (triggers as Trigger[] | null) ?? [];
}

export interface ProcessCommentResult {
  matched: boolean;
  skipped?: "already_processed" | "repeat_comment";
  triggerId?: string;
  error?: string;
}

/**
 * Process one inbound comment: match a comment trigger, send the flow's DM, then
 * post the public reply. Idempotent across webhook redeliveries via the
 * (channel_id, platform_comment_id) unique log row, which is claimed up front.
 */
export async function processComment({
  supabase,
  channel,
  comment,
}: {
  supabase: SupabaseClient<Database>;
  channel: Channel;
  comment: IncomingComment;
}): Promise<ProcessCommentResult> {
  const { data: claimed, error: claimError } = await supabase
    .from("comment_logs")
    .upsert(logRow(channel, comment, null), {
      onConflict: "channel_id,platform_comment_id",
      ignoreDuplicates: true,
    })
    .select("id");
  if (claimError) throw new Error(`comment could not be logged: ${claimError.message}`);
  if (!claimed?.length) return { matched: false, skipped: "already_processed" };

  const triggers = await getActiveCommentTriggers(supabase, {
    channelId: channel.id,
    workspaceId: channel.workspace_id,
  });
  const trigger = matchCommentTrigger(triggers, comment);
  if (!trigger) return { matched: false };

  if (await alreadyAnswered(supabase, channel, comment, trigger.id)) {
    await logComment({
      supabase,
      channel,
      comment,
      triggerId: trigger.id,
      error: "Skipped: this person already got the DM for this post today",
    });
    return { matched: true, triggerId: trigger.id, skipped: "repeat_comment" };
  }

  let dmSent = false;
  let replySent = false;
  let error: string | undefined;
  try {
    const { contactId, conversationId, name } = await saveCommenter(supabase, channel, comment);
    const run = await executeFlow(
      supabase,
      {
        triggerId: trigger.id,
        flowId: trigger.flow_id,
        entryNodeId: triggerConfig(trigger).nodeId,
        channelId: channel.id,
        contactId,
        conversationId,
        workspaceId: channel.workspace_id,
        incomingMessage: { text: comment.text },
        variables: {
          comment_id: comment.id,
          comment_text: comment.text,
          commenter_name: name,
          post_id: comment.postId,
        },
      },
      { triggerType: trigger.type },
    );
    dmSent = run.sent > 0;
    error = run.error;

    // "Check your DMs" is only true once the DM went out.
    const { replyText } = triggerConfig(trigger);
    if (replyText?.trim() && (dmSent || !error)) {
      replySent = await replyToComment(supabase, {
        workspaceId: channel.workspace_id,
        channelId: channel.id,
        commentId: comment.id,
        postId: comment.postId,
        text: interpolate(pickVariant(replyText), {
          commenter_name: name,
          username: comment.author.username,
          comment_text: comment.text,
        }),
      });
    }

    await supabase.from("analytics_events").insert({
      workspace_id: channel.workspace_id,
      flow_id: trigger.flow_id,
      contact_id: contactId,
      event_type: "comment_matched",
      metadata: {
        triggerId: trigger.id,
        postId: comment.postId,
        commentId: comment.id,
        dmSent,
        replySent,
      } as unknown as Json,
    });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    console.error("Failed to run comment flow:", error);
  }

  await logComment({ supabase, channel, comment, triggerId: trigger.id, dmSent, replySent, error });
  return { matched: true, triggerId: trigger.id, ...(error ? { error } : {}) };
}

async function alreadyAnswered(
  supabase: SupabaseClient<Database>,
  channel: Channel,
  comment: IncomingComment,
  triggerId: string,
): Promise<boolean> {
  if (!comment.author.id) return false;
  const { count } = await supabase
    .from("comment_logs")
    .select("id", { count: "exact", head: true })
    .eq("channel_id", channel.id)
    .eq("post_id", comment.postId)
    .eq("author_id", comment.author.id)
    .eq("matched_trigger_id", triggerId)
    .eq("dm_sent", true)
    .gte("created_at", new Date(Date.now() - REPEAT_WINDOW_MS).toISOString());
  return (count ?? 0) > 0;
}

async function saveCommenter(
  supabase: SupabaseClient<Database>,
  channel: Channel,
  comment: IncomingComment,
) {
  const { author } = comment;
  const name = author.name || author.username || "Unknown commenter";
  const now = new Date().toISOString();
  const contact = await upsertContactForSender({
    supabase,
    channel,
    senderId: author.id || `comment_${comment.id}`,
    senderName: name,
    senderPicture: null,
    senderUsername: author.username ?? null,
    interactionAt: now,
    // A comment does not open the 24h messaging window
    stampExisting: false,
  });
  if (!contact) throw new Error("Failed to create contact");

  // Zernio only has a DM conversation once the private reply is answered, so
  // late_conversation_id is left alone here.
  const { data: conversation, error } = await supabase
    .from("conversations")
    .upsert(
      {
        workspace_id: channel.workspace_id,
        channel_id: channel.id,
        contact_id: contact.contactId,
        platform: channel.platform,
        last_message_at: now,
        last_message_preview: `[Comment] ${Array.from(comment.text).slice(0, 80).join("")}`,
      },
      { onConflict: "channel_id,contact_id" },
    )
    .select("id")
    .single();
  if (error || !conversation) throw new Error("Failed to save conversation");
  return { contactId: contact.contactId, conversationId: conversation.id, name };
}

function logRow(channel: Channel, comment: IncomingComment, triggerId: string | null) {
  return {
    channel_id: channel.id,
    workspace_id: channel.workspace_id,
    post_id: comment.postId,
    platform_comment_id: comment.id,
    author_id: comment.author.id || null,
    author_name: comment.author.name || null,
    author_username: comment.author.username || null,
    comment_text: comment.text,
    matched_trigger_id: triggerId,
  };
}

async function logComment({
  supabase,
  channel,
  comment,
  triggerId,
  dmSent = false,
  replySent = false,
  error,
}: {
  supabase: SupabaseClient<Database>;
  channel: Channel;
  comment: IncomingComment;
  triggerId: string | null;
  dmSent?: boolean;
  replySent?: boolean;
  error?: string;
}): Promise<void> {
  await supabase.from("comment_logs").upsert(
    {
      ...logRow(channel, comment, triggerId),
      dm_sent: dmSent,
      reply_sent: replySent,
      ...(error ? { error } : {}),
    },
    { onConflict: "channel_id,platform_comment_id" },
  );
}
