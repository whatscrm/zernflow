import { NextRequest, NextResponse, after } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { resolveWebhookSecret, verifyWebhookSignature } from "@/lib/zernio-webhook";
import { handleInboundMessage, handleOutgoingMessage } from "@/lib/inbound";
import { processComment } from "@/lib/comment-processor";
import { isOutgoing } from "@/lib/conversation-history";
import { messagePreview } from "@/lib/message-preview";
import type { Database } from "@/lib/types/database";

/** Flows run after the response, so give them room (AI replies, short waits). */
export const maxDuration = 60;

type Client = Awaited<ReturnType<typeof createServiceClient>>;
type Channel = Database["public"]["Tables"]["channels"]["Row"];

// ── Zernio webhook payloads ─────────────────────────────────────────────────

interface MessagePayload {
  id?: string;
  event: "message.received" | "message.sent";
  message: {
    id: string;
    conversationId: string;
    platformMessageId?: string;
    direction: string;
    text: string | null;
    attachments?: Array<{ type: string; url: string }>;
    sender: {
      id: string;
      name?: string | null;
      username?: string | null;
      picture?: string | null;
      instagramProfile?: { isFollower?: boolean | null } | null;
    };
  };
  conversation: { id: string };
  account: { id: string };
  metadata?: {
    quickReplyPayload?: string;
    callbackData?: string;
    postbackPayload?: string;
    postbackTitle?: string;
    /** WhatsApp reply buttons */
    interactiveId?: string;
    buttonPayload?: string;
    storyReply?: unknown;
    isStoryMention?: boolean;
    referral?: { ref?: string | null } | null;
  } | null;
}

interface CommentPayload {
  id?: string;
  event: "comment.received";
  comment: {
    id: string;
    /** Zernio post ID; null when the comment is on a post not published through Zernio. */
    postId: string | null;
    platformPostId: string;
    text: string;
    author?: { id?: string; username?: string; name?: string };
    isReply?: boolean;
  };
  account: { id: string };
}

export async function POST(request: NextRequest) {
  try {
    return await handleWebhook(request);
  } catch (err) {
    console.error("Webhook handler error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

async function handleWebhook(request: NextRequest) {
  const body = await request.text();
  const headers = request.headers;
  // X-Late-* are the names Zernio used before its rename; it sends both.
  const signature = headers.get("x-zernio-signature") ?? headers.get("x-late-signature");

  let payload: MessagePayload | CommentPayload;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const handled = ["message.received", "message.sent", "comment.received"];
  if (!handled.includes(payload?.event) || !payload.account?.id) {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const supabase = await createServiceClient();
  const { data: candidates, error } = await supabase
    .from("channels")
    .select("*")
    .eq("late_account_id", payload.account.id)
    .eq("is_active", true);
  if (error) throw new Error(`channels could not be loaded: ${error.message}`);
  if (!candidates?.length) {
    // Not one of our accounts. A 4xx would only make Zernio retry.
    return NextResponse.json({ ok: true, skipped: true, reason: "unknown_account" });
  }

  // The same account may be connected in two workspaces, each with its own
  // secret; the signature tells which one this delivery is for.
  const channels: Channel[] = [];
  for (const channel of candidates) {
    const secret = await resolveWebhookSecret(supabase, channel);
    if (!secret) {
      console.error(`No webhook secret for channel ${channel.id}. Press Sync on the Channels page.`);
    } else if (verifyWebhookSignature(secret, body, signature)) {
      channels.push(channel);
    }
  }
  if (channels.length === 0) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const eventId = payload.id || headers.get("x-zernio-event-id") || headers.get("x-late-event-id");
  for (const channel of channels) {
    // Zernio retries with the same id; a flow must never run twice for it.
    if (!(await claimWebhookEvent(supabase, eventId && `${eventId}:${channel.id}`))) continue;
    // Ack first: Zernio aborts deliveries at 5s, and flows take longer.
    after(async () => {
      try {
        await processEvent(supabase, channel, payload);
      } catch (err) {
        console.error(`Webhook ${payload.event} processing error:`, err);
      }
    });
  }
  return NextResponse.json({ ok: true });
}

/** Returns false when another delivery of the same event was already taken. */
async function claimWebhookEvent(supabase: Client, eventId: string | null | undefined) {
  if (!eventId) return true;
  const { error } = await supabase.from("webhook_events").insert({ event_id: eventId });
  if (!error) return true;
  if (error.code === "23505") return false;
  // Table missing / transient DB error: fail open so deliveries keep working.
  console.error("webhook_events claim failed:", error);
  return true;
}

async function processEvent(
  supabase: Client,
  channel: Channel,
  payload: MessagePayload | CommentPayload
) {
  if (payload.event === "comment.received") {
    const { comment } = payload;
    if (await isOwnAccount(supabase, channel, comment.author)) return;
    await processComment({
      supabase,
      channel,
      comment: {
        id: comment.id,
        // Native posts have a null postId; Zernio accepts the platform id instead.
        postId: comment.postId || comment.platformPostId,
        platformPostId: comment.platformPostId,
        text: comment.text ?? "",
        author: comment.author ?? {},
        isReply: comment.isReply ?? false,
      },
    });
    return;
  }

  const { message, conversation, metadata } = payload;
  if (payload.event === "message.sent" || isOutgoing(message.direction)) {
    await handleOutgoingMessage(supabase, channel, {
      messageIds: [message.platformMessageId, message.id].filter((id): id is string => !!id),
      text: message.text,
      lateConversationId: conversation.id,
    });
    return;
  }

  // Both sides of a chat can be connected accounts (typically while testing).
  if (await isOwnAccount(supabase, channel, message.sender)) return;

  await handleInboundMessage(supabase, channel, {
    message: {
      text: message.text || metadata?.postbackTitle || undefined,
      postbackPayload:
        metadata?.postbackPayload || metadata?.interactiveId || metadata?.buttonPayload || undefined,
      quickReplyPayload: metadata?.quickReplyPayload || undefined,
      callbackData: metadata?.callbackData || undefined,
      storyReply: !!metadata?.storyReply,
      storyMention: !!metadata?.isStoryMention,
      ref: metadata?.referral?.ref || undefined,
      sender: {
        id: message.sender.id,
        name: message.sender.name || undefined,
        username: message.sender.username || undefined,
      },
    },
    sender: message.sender,
    lateConversationId: conversation.id,
    preview: metadata?.isStoryMention
      ? "[Mentioned you in a story]"
      : messagePreview(message.text || metadata?.postbackTitle) ||
        (message.attachments?.length ? "[Attachment]" : ""),
    isFollower: message.sender.instagramProfile?.isFollower ?? undefined,
  });
}

async function isOwnAccount(
  supabase: Client,
  channel: Channel,
  author: { username?: string | null } | undefined
): Promise<boolean> {
  const username = author?.username?.replace(/^@/, "").toLowerCase();
  if (!username) return false;
  const { data } = await supabase
    .from("channels")
    .select("username")
    .eq("workspace_id", channel.workspace_id)
    .eq("platform", channel.platform)
    .eq("is_active", true);
  return (data ?? []).some((c) => c.username?.replace(/^@/, "").toLowerCase() === username);
}
