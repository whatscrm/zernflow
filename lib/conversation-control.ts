import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { pauseAfterHumanReply } from "./automation-state";

type Client = SupabaseClient<Database>;

/** Ends every flow in progress for a contact, including ones sitting in a Delay. */
export async function stopActiveSessions(
  supabase: Client,
  { contactId, channelId }: { contactId: string; channelId?: string }
) {
  let query = supabase
    .from("flow_sessions")
    .update({ status: "cancelled", waiting_for_input: false })
    .eq("contact_id", contactId)
    .eq("status", "active");
  if (channelId) query = query.eq("channel_id", channelId);
  const { error } = await query;
  if (error) console.error("Could not stop active flows:", error.message);
}

/** A person on the team answered: the bot steps back from this conversation. */
export async function pauseForHumanReply(supabase: Client, conversationId: string) {
  const { data: conversation } = await supabase
    .from("conversations")
    .select("*")
    .eq("id", conversationId)
    .single();
  if (!conversation) return;
  const { data: workspace } = await supabase
    .from("workspaces")
    .select("human_pause_hours")
    .eq("id", conversation.workspace_id)
    .single();
  const { error } = await supabase
    .from("conversations")
    .update(pauseAfterHumanReply(workspace?.human_pause_hours ?? 24, conversation))
    .eq("id", conversationId);
  if (error) throw new Error(`Could not pause automation: ${error.message}`);
  await stopActiveSessions(supabase, {
    contactId: conversation.contact_id,
    channelId: conversation.channel_id,
  });
}

/** Puts a conversation in the "Needs reply" list; with `pause`, the bot also goes quiet. */
export async function requestHuman(
  supabase: Client,
  conversationId: string,
  { note, pause }: { note?: string; pause: boolean }
) {
  const { error } = await supabase
    .from("conversations")
    .update({
      needs_human: true,
      handoff_note: note?.trim() || null,
      status: "open",
      ...(pause ? { is_automation_paused: true, automation_paused_until: null } : {}),
    })
    .eq("id", conversationId);
  if (error) throw new Error(`Could not hand the conversation over: ${error.message}`);
}
