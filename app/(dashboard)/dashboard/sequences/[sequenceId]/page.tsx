import { getWorkspace } from "@/lib/workspace";
import { notFound } from "next/navigation";
import { SequenceEditor } from "@/components/sequences/sequence-editor";
import { EnrollmentList } from "@/components/sequences/enrollment-list";
import type { SequenceStep } from "@/lib/types/database";

export default async function SequenceDetailPage({
  params,
}: {
  params: Promise<{ sequenceId: string }>;
}) {
  const { sequenceId } = await params;
  const { workspace, supabase } = await getWorkspace();

  const { data: sequence } = await supabase
    .from("sequences")
    .select("*")
    .eq("id", sequenceId)
    .eq("workspace_id", workspace.id)
    .single();

  if (!sequence) {
    notFound();
  }

  // Active contacts first ("active" sorts before "cancelled" and "completed")
  const { data: enrollments, count } = await supabase
    .from("sequence_enrollments")
    .select("*, contacts(display_name, email)", { count: "exact" })
    .eq("sequence_id", sequenceId)
    .order("status")
    .order("enrolled_at", { ascending: false })
    .limit(200);

  return (
    <div className="flex h-full flex-col">
      <SequenceEditor
        key={sequence.id}
        sequence={{
          id: sequence.id,
          name: sequence.name,
          description: sequence.description,
          status: sequence.status as "draft" | "active" | "paused",
          steps: (sequence.steps as unknown as SequenceStep[]) || [],
        }}
      />
      <div className="border-t border-border">
        <EnrollmentList
          total={count ?? 0}
          stepCount={((sequence.steps as unknown as SequenceStep[]) || []).length}
          sequenceStatus={sequence.status as "draft" | "active" | "paused"}
          enrollments={
            (enrollments ?? []).map((e) => ({
              id: e.id,
              contactName:
                (e.contacts as { display_name: string | null; email: string | null } | null)
                  ?.display_name ||
                (e.contacts as { display_name: string | null; email: string | null } | null)
                  ?.email ||
                "Unknown",
              contactId: e.contact_id,
              nextStepAt: e.next_step_at,
              currentStepIndex: e.current_step_index,
              status: e.status as "active" | "completed" | "cancelled",
              enrolledAt: e.enrolled_at,
            }))
          }
        />
      </div>
    </div>
  );
}
