import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, SequenceStep } from "@/lib/types/database";

export function stepDueAt(step: SequenceStep | undefined, now = Date.now()): string {
  const minutes = step?.type === "delay" ? Number(step.delayMinutes) || 0 : 0;
  return new Date(now + minutes * 60_000).toISOString();
}

/** Starts a contact on a sequence. Someone who finished it before starts over. */
export async function enrollInSequence(
  supabase: SupabaseClient<Database>,
  {
    workspaceId,
    sequenceId,
    contactId,
    channelId,
  }: { workspaceId: string; sequenceId: string; contactId: string; channelId: string }
): Promise<{ enrolled: boolean; reason?: string }> {
  const { data: sequence } = await supabase
    .from("sequences")
    .select("id, steps, status")
    .eq("id", sequenceId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!sequence) return { enrolled: false, reason: "The sequence does not exist" };
  if (sequence.status !== "active") return { enrolled: false, reason: "The sequence is not active" };

  const steps = (sequence.steps as unknown as SequenceStep[] | null) ?? [];
  if (steps.length === 0) return { enrolled: false, reason: "The sequence has no steps" };

  const next_step_at = stepDueAt(steps[0]);
  const { error } = await supabase.from("sequence_enrollments").insert({
    sequence_id: sequenceId,
    contact_id: contactId,
    channel_id: channelId,
    next_step_at,
  });
  if (!error) return { enrolled: true };
  if (error.code !== "23505") return { enrolled: false, reason: error.message };

  const { data: restarted } = await supabase
    .from("sequence_enrollments")
    .update({
      status: "active",
      channel_id: channelId,
      current_step_index: 0,
      next_step_at,
      claimed_at: null,
      completed_at: null,
      enrolled_at: new Date().toISOString(),
    })
    .eq("sequence_id", sequenceId)
    .eq("contact_id", contactId)
    .neq("status", "active")
    .select("id");
  return restarted?.length
    ? { enrolled: true }
    : { enrolled: false, reason: "The contact is already in this sequence" };
}
