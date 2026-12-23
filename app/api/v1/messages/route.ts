import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { apiError, readJson } from "@/lib/api";
import { loadHistory } from "@/lib/conversation-history";
import { pauseForHumanReply } from "@/lib/conversation-control";
import { sendAsTeammate } from "@/lib/outbound";
import { isEchoOf } from "@/lib/inbound";

export const maxDuration = 30;

/**
 * GET /api/v1/messages?conversationId=...
 *
 * The latest messages, from Zernio (source of truth), plus who sent ours.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return apiError("Unauthorized", 401);

  const conversationId = request.nextUrl.searchParams.get("conversationId");
  if (!conversationId) return apiError("conversationId required");

  // Row-level security limits this to the user's own workspaces.
  const { data: conversation } = await supabase
    .from("conversations")
    .select("late_conversation_id, channels(late_account_id), workspaces(late_api_key_encrypted)")
    .eq("id", conversationId)
    .single();
  if (!conversation) return apiError("Conversation not found", 404);
  const channel = conversation.channels as unknown as { late_account_id: string } | null;
  const workspace = conversation.workspaces as unknown as {
    late_api_key_encrypted: string | null;
  } | null;
  if (!workspace?.late_api_key_encrypted) return apiError("API key not configured");
  // Known only from a comment so far: there is no DM thread yet.
  if (!conversation.late_conversation_id || !channel) return NextResponse.json([]);

  try {
    const [history, { data: ours }] = await Promise.all([
      loadHistory({
        apiKey: workspace.late_api_key_encrypted,
        accountId: channel.late_account_id,
        lateConversationId: conversation.late_conversation_id,
      }),
      supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .eq("direction", "outbound")
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

    return NextResponse.json(
      history.map((m) => {
        const sentAt = Date.parse(m.createdAt);
        const local =
          m.direction === "outbound"
            ? (ours ?? []).find((o) => isEchoOf(o, { messageIds: [m.id], text: m.text }, sentAt))
            : undefined;
        return {
          id: m.id,
          conversation_id: conversationId,
          direction: m.direction,
          text: m.text,
          attachments: m.attachments,
          quick_reply_payload: null,
          postback_payload: null,
          callback_data: null,
          platform_message_id: m.id,
          sent_by_flow_id: local?.sent_by_flow_id ?? null,
          sent_by_node_id: local?.sent_by_node_id ?? null,
          sent_by_user_id: local?.sent_by_user_id ?? null,
          status: "sent",
          created_at: m.createdAt,
        };
      })
    );
  } catch (error) {
    console.error("Failed to fetch messages from Zernio API:", error);
    return apiError("Failed to fetch messages", 502);
  }
}

/**
 * POST /api/v1/messages { conversationId, text }
 *
 * Sends a teammate's message and makes the bot step back from the chat.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return apiError("Unauthorized", 401);

  const { conversationId, text } = await readJson(request);
  if (!conversationId || typeof text !== "string" || !text.trim()) {
    return apiError("conversationId and text required");
  }
  const { data: conversation } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .single();
  if (!conversation) return apiError("Conversation not found", 404);

  // Access is checked above; flows in progress can only be stopped server-side.
  const service = await createServiceClient();
  // First, so no automatic message slips in next to the human one.
  await pauseForHumanReply(service, conversationId);

  const result = await sendAsTeammate(service, { conversationId, text, userId: user.id });
  if (result.status !== "sent") return apiError(`Not sent: ${result.error}`, 502);
  return NextResponse.json(
    {
      id: result.messageId ?? `sent-${Date.now()}`,
      conversation_id: conversationId,
      direction: "outbound",
      text,
      attachments: null,
      quick_reply_payload: null,
      postback_payload: null,
      callback_data: null,
      platform_message_id: result.messageId,
      sent_by_flow_id: null,
      sent_by_node_id: null,
      sent_by_user_id: user.id,
      status: "sent",
      created_at: new Date().toISOString(),
    },
    { status: 201 }
  );
}
