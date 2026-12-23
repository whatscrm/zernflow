"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Users, XCircle, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { cancelEnrollment } from "@/lib/actions/sequences";

interface Enrollment {
  id: string;
  contactId: string;
  contactName: string;
  nextStepAt: string | null;
  currentStepIndex: number;
  status: "active" | "completed" | "cancelled";
  enrolledAt: string;
}

const statusConfig = {
  active: {
    label: "Active",
    classes:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
  },
  completed: {
    label: "Completed",
    classes:
      "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
  },
  cancelled: {
    label: "Cancelled",
    classes: "bg-muted text-muted-foreground",
  },
};

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function progress(e: Enrollment, stepCount: number, paused: boolean): string {
  if (e.status === "completed") return "All steps done";
  const step = `Step ${Math.min(e.currentStepIndex + 1, stepCount)} of ${stepCount}`;
  if (e.status === "cancelled") return `Stopped at step ${e.currentStepIndex + 1}`;
  if (paused) return `${step}, waiting while the sequence is paused`;
  return e.nextStepAt ? `${step}, next ${formatDate(e.nextStepAt)}` : step;
}

export function EnrollmentList({
  enrollments,
  total,
  stepCount,
  sequenceStatus,
}: {
  enrollments: Enrollment[];
  total: number;
  stepCount: number;
  sequenceStatus: "draft" | "active" | "paused";
}) {
  const router = useRouter();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleCancel(enrollmentId: string) {
    setCancelling(enrollmentId);
    setError(null);
    try {
      const result = await cancelEnrollment(enrollmentId);
      if (result.error) setError(result.error);
      else router.refresh();
    } catch {
      setError("Could not cancel the enrollment. Try again.");
    }
    setCancelling(null);
  }

  return (
    <div className="px-8 py-6">
      <div className="mx-auto max-w-2xl">
        <h2 className="text-lg font-semibold">Enrollments</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Contacts in this sequence now or before. Someone who unsubscribes, or
          whose reply window has closed, is taken out automatically.
        </p>
        {total > enrollments.length && (
          <p className="mt-1 text-xs text-muted-foreground">
            Showing {enrollments.length} of {total}, active ones first
          </p>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}

        {enrollments.length === 0 ? (
          <div className="mt-6 rounded-lg border border-dashed border-border p-8 text-center">
            <Users className="mx-auto h-8 w-8 text-muted-foreground/40" />
            <p className="mt-2 text-sm text-muted-foreground">
              No contacts enrolled yet
            </p>
            <p className="mt-1 text-xs text-muted-foreground/70">
              Add contacts from a flow or from their contact page
            </p>
          </div>
        ) : (
          <div className="mt-4 divide-y divide-border rounded-lg border border-border">
            {enrollments.map((enrollment) => {
              const status = statusConfig[enrollment.status];
              const isCancelling = cancelling === enrollment.id;

              return (
                <div
                  key={enrollment.id}
                  className="flex items-center gap-4 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/dashboard/contacts/${enrollment.contactId}`}
                      className="block truncate text-sm font-medium hover:underline"
                    >
                      {enrollment.contactName}
                    </Link>
                    <p className="text-xs text-muted-foreground" suppressHydrationWarning>
                      {progress(enrollment, stepCount, sequenceStatus !== "active")}
                      <span className="mx-1.5">-</span>
                      Enrolled {formatDate(enrollment.enrolledAt)}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium",
                      status.classes
                    )}
                  >
                    {status.label}
                  </span>
                  {enrollment.status === "active" && (
                    <button
                      onClick={() => handleCancel(enrollment.id)}
                      disabled={isCancelling}
                      className="rounded-lg p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400 disabled:opacity-50"
                      title="Cancel enrollment"
                    >
                      {isCancelling ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
