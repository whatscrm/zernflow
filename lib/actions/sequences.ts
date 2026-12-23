"use server";

import { getWorkspace } from "@/lib/workspace";
import { revalidatePath } from "next/cache";
import { enrollInSequence } from "@/lib/sequence-enrollment";
import type { SequenceStep } from "@/lib/types/database";

export async function createSequence(name: string) {
  const { workspace, supabase } = await getWorkspace();

  const trimmed = name.trim();
  if (!trimmed) return { error: "Name is required" };

  const { data, error } = await supabase
    .from("sequences")
    .insert({ workspace_id: workspace.id, name: trimmed })
    .select()
    .single();

  if (error) return { error: error.message };

  revalidatePath("/dashboard/sequences");
  return { ok: true, sequence: data };
}

export async function updateSequence(
  sequenceId: string,
  updates: {
    name?: string;
    description?: string | null;
    steps?: SequenceStep[];
    status?: "draft" | "active" | "paused";
  }
) {
  const { workspace, supabase } = await getWorkspace();

  // Verify ownership
  const { data: existing } = await supabase
    .from("sequences")
    .select("id")
    .eq("id", sequenceId)
    .eq("workspace_id", workspace.id)
    .single();

  if (!existing) return { error: "Sequence not found" };

  const { data, error } = await supabase
    .from("sequences")
    .update({
      ...updates,
      steps: updates.steps ? JSON.parse(JSON.stringify(updates.steps)) : undefined,
      updated_at: new Date().toISOString(),
    })
    .eq("id", sequenceId)
    .select()
    .single();

  if (error) return { error: error.message };

  revalidatePath("/dashboard/sequences");
  revalidatePath(`/dashboard/sequences/${sequenceId}`);
  return { ok: true, sequence: data };
}

export async function deleteSequence(sequenceId: string) {
  const { workspace, supabase } = await getWorkspace();

  const { error } = await supabase
    .from("sequences")
    .delete()
    .eq("id", sequenceId)
    .eq("workspace_id", workspace.id);

  if (error) return { error: error.message };

  revalidatePath("/dashboard/sequences");
  return { ok: true };
}

export async function enrollContact(
  sequenceId: string,
  contactId: string,
  channelId: string
) {
  const { workspace, supabase } = await getWorkspace();

  const { data: conversation } = await supabase
    .from("conversations")
    .select("id")
    .eq("workspace_id", workspace.id)
    .eq("contact_id", contactId)
    .eq("channel_id", channelId)
    .limit(1)
    .maybeSingle();
  if (!conversation) return { error: "This contact has no conversation on that channel" };

  const result = await enrollInSequence(supabase, {
    workspaceId: workspace.id,
    sequenceId,
    contactId,
    channelId,
  });
  if (!result.enrolled) return { error: result.reason ?? "Could not enroll the contact" };

  revalidatePath(`/dashboard/sequences/${sequenceId}`);
  return { ok: true };
}

export async function cancelEnrollment(enrollmentId: string) {
  const { workspace, supabase } = await getWorkspace();

  // Verify the enrollment belongs to a sequence in this workspace
  const { data: enrollment } = await supabase
    .from("sequence_enrollments")
    .select("id, sequence_id, sequences!inner(workspace_id)")
    .eq("id", enrollmentId)
    .single();

  if (!enrollment) return { error: "Enrollment not found" };

  const seq = enrollment.sequences as unknown as { workspace_id: string };
  if (seq.workspace_id !== workspace.id) {
    return { error: "Enrollment not found" };
  }

  const { error } = await supabase
    .from("sequence_enrollments")
    .update({ status: "cancelled" })
    .eq("id", enrollmentId);

  if (error) return { error: error.message };

  revalidatePath(`/dashboard/sequences/${enrollment.sequence_id}`);
  return { ok: true };
}
