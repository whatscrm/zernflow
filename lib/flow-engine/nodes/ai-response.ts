import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { FlowExecutionContext, AiResponseNodeData } from "../types";
import { generateReply } from "@/lib/ai";
import { loadHistory, type HistoryMessage } from "@/lib/conversation-history";

export type AiOutcome =
  | { type: "text"; text: string }
  | { type: "handoff" }
  | { type: "error"; error: string };

/** Writes the reply; the engine decides whether and how to send it. */
export async function generateAiResponse(
  supabase: SupabaseClient<Database>,
  data: AiResponseNodeData,
  context: FlowExecutionContext
): Promise<AiOutcome> {
  try {
    const [{ data: workspace }, { data: channel }, { data: conversation }] = await Promise.all([
      supabase
        .from("workspaces")
        .select("late_api_key_encrypted, ai_api_key, ai_knowledge")
        .eq("id", context.workspaceId)
        .single(),
      supabase.from("channels").select("late_account_id").eq("id", context.channelId).single(),
      supabase
        .from("conversations")
        .select("late_conversation_id")
        .eq("id", context.conversationId)
        .single(),
    ]);

    let history: Pick<HistoryMessage, "direction" | "text">[] = [];
    if (workspace?.late_api_key_encrypted && channel && conversation?.late_conversation_id) {
      history = await loadHistory({
        apiKey: workspace.late_api_key_encrypted,
        accountId: channel.late_account_id,
        lateConversationId: conversation.late_conversation_id,
        limit: data.contextMessages || 10,
      });
    }
    // The message being answered may not be in Zernio's history yet.
    const current = context.incomingMessage.text ?? stringOr(context.variables?.message);
    if (current && !history.some((m) => m.direction === "inbound" && m.text?.trim() === current.trim())) {
      history = [...history, { direction: "inbound", text: current }];
    }

    const reply = await generateReply({
      apiKey: workspace?.ai_api_key,
      model: data.model,
      instructions: data.systemPrompt,
      knowledge: [workspace?.ai_knowledge, data.knowledge],
      history,
      temperature: data.temperature,
      maxTokens: data.maxTokens,
      allowHandoff: data.handoff !== false,
    });
    return reply.handoff ? { type: "handoff" } : { type: "text", text: reply.text };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("AI response failed:", error);
    return { type: "error", error };
  }
}

const stringOr = (v: unknown) => (typeof v === "string" ? v : undefined);
