import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, SequenceStep } from "@/lib/types/database";
import { sendMessage } from "@/lib/outbound";
import { stepDueAt } from "@/lib/sequence-enrollment";
import { interpolateDeep, firstNameOf } from "@/lib/flow-engine/variables";

type Client = SupabaseClient<Database>;
type Enrollment = Database["public"]["Tables"]["sequence_enrollments"]["Row"] & {
  sequences: { workspace_id: string; steps: unknown; status: string } | null;
};

/** A claim this old belongs to a run that died. */
const STALE_CLAIM_MS = 5 * 60_000;
/** Try again later while a teammate is talking to the contact. */
const PAUSED_RETRY_MS = 3_600_000;
const CRM_RETRY_MS = 5 * 60_000;
const BATCH = 50;

/** Sends every sequence step that is due. */
export async function processSequenceSteps(supabase: Client, deadline = Date.now() + 45_000) {
  let processed = 0;
  let failed = 0;

  while (Date.now() < deadline) {
    const now = new Date();
    const stale = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
    const { data, error } = await supabase
      .from("sequence_enrollments")
      // Paused sequences keep their contacts and go on where they were.
      .select("*, sequences!inner(workspace_id, steps, status)")
      .eq("status", "active")
      .eq("sequences.status", "active")
      .lte("next_step_at", now.toISOString())
      .or(`claimed_at.is.null,claimed_at.lt.${stale}`)
      .order("next_step_at")
      .limit(BATCH);
    if (error) {
      console.error("Failed to fetch sequence enrollments:", error);
      break;
    }
    if (!data?.length) break;

    for (const enrollment of data as unknown as Enrollment[]) {
      if (Date.now() >= deadline) break;
      if (!(await claim(supabase, enrollment, stale))) continue;
      try {
        await runStep(supabase, enrollment);
        processed++;
      } catch (err) {
        // The claim stays, so the step is retried once it goes stale.
        console.error(`Sequence enrollment ${enrollment.id} failed:`, err);
        failed++;
      }
    }
  }
  return { processed, failed };
}

/** Overlapping cron runs must not both send the same step. */
async function claim(supabase: Client, enrollment: Enrollment, stale: string) {
  const { data } = await supabase
    .from("sequence_enrollments")
    .update({ claimed_at: new Date().toISOString() })
    .eq("id", enrollment.id)
    .eq("status", "active")
    .eq("current_step_index", enrollment.current_step_index)
    .or(`claimed_at.is.null,claimed_at.lt.${stale}`)
    .select("id");
  return !!data?.length;
}

async function runStep(supabase: Client, enrollment: Enrollment) {
  const steps = (enrollment.sequences?.steps as SequenceStep[] | null) ?? [];
  const index = enrollment.current_step_index;
  const step = steps[index];

  const update = async (
    values: Database["public"]["Tables"]["sequence_enrollments"]["Update"]
  ) => {
    const { error } = await supabase
      .from("sequence_enrollments")
      .update({ ...values, claimed_at: null })
      .eq("id", enrollment.id)
      .eq("status", "active");
    if (error) throw new Error(error.message);
  };

  if (step?.type === "message" && step.content?.trim()) {
    const { data: conversation } = await supabase
      .from("conversations")
      .select("id, contacts(display_name)")
      .eq("contact_id", enrollment.contact_id)
      .eq("channel_id", enrollment.channel_id)
      .maybeSingle();
    if (!conversation) return update({ status: "cancelled" });

    const name = (conversation.contacts as unknown as { display_name: string | null } | null)
      ?.display_name;
    const result = await sendMessage(supabase, {
      conversationId: conversation.id,
      content: interpolateDeep(
        { text: step.content },
        { name: name ?? "", first_name: firstNameOf(name) ?? "" }
      ),
      kind: "unprompted",
    });
    if (result.status === "refused") {
      const retryMs = {
        paused: PAUSED_RETRY_MS,
        automation_off: PAUSED_RETRY_MS,
        crm_unavailable: CRM_RETRY_MS,
      }[result.reason as string];
      return update(
        retryMs
          ? { next_step_at: new Date(Date.now() + retryMs).toISOString() }
          : { status: "cancelled" }
      );
    }
    if (result.status === "failed") return update({ status: "cancelled" });
  }

  const next = index + 1;
  return update(
    next >= steps.length
      ? {
          current_step_index: next,
          status: "completed",
          completed_at: new Date().toISOString(),
          next_step_at: null,
        }
      : { current_step_index: next, next_step_at: stepDueAt(steps[next]) }
  );
}
