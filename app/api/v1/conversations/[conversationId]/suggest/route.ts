import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";
import { generateReply } from "@/lib/ai";
import { loadHistory } from "@/lib/conversation-history";

export const maxDuration = 60;

/** POST: drafts a reply for a teammate to edit and send. Sends nothing itself. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace } = ctx;

  const { data: conversation } = await supabase
    .from("conversations")
    .select("late_conversation_id, channels(late_account_id)")
    .eq("id", conversationId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  const accountId = (conversation?.channels as unknown as { late_account_id: string } | null)
    ?.late_account_id;
  if (!conversation?.late_conversation_id || !accountId) {
    return apiError("This contact has not started a DM yet", 404);
  }
  if (!workspace.late_api_key_encrypted) return apiError("Zernio API key not configured");

  try {
    const history = await loadHistory({
      apiKey: workspace.late_api_key_encrypted,
      accountId,
      lateConversationId: conversation.late_conversation_id,
      limit: 20,
    });
    const reply = await generateReply({
      apiKey: workspace.ai_api_key,
      knowledge: [workspace.ai_knowledge],
      history,
    });
    if (!reply.text) return apiError("The AI had no suggestion", 502);
    return NextResponse.json({ text: reply.text });
  } catch (err) {
    console.error("Reply suggestion failed:", err);
    return apiError(`No suggestion: ${err instanceof Error ? err.message : err}`, 502);
  }
}
