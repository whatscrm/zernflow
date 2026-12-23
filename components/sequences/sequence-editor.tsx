"use client";

import { useState, useCallback } from "react";
import {
  ArrowLeft,
  Plus,
  Trash2,
  MessageSquare,
  Clock,
  Loader2,
  AlertCircle,
  CheckCircle2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { updateSequence, deleteSequence } from "@/lib/actions/sequences";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { SequenceStep } from "@/lib/types/database";

interface SequenceEditorProps {
  sequence: {
    id: string;
    name: string;
    description: string | null;
    status: "draft" | "active" | "paused";
    steps: SequenceStep[];
  };
}

const statusConfig = {
  draft: {
    label: "Draft",
    classes: "bg-muted text-muted-foreground",
  },
  active: {
    label: "Active",
    classes:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
  },
  paused: {
    label: "Paused",
    classes:
      "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400",
  },
};

const DAY_MINUTES = 24 * 60;

/** Steps carry a key while being edited, so each card keeps its own input. */
type EditorStep = SequenceStep & { key: string };

const withoutKeys = (steps: EditorStep[]): SequenceStep[] =>
  steps.map(({ key: _key, ...step }) => step);

/** Minutes from enrollment to the last message. */
function minutesUntilLastMessage(steps: SequenceStep[]): number {
  let elapsed = 0;
  let last = 0;
  for (const step of steps) {
    if (step.type === "delay") elapsed += step.delayMinutes || 0;
    else last = elapsed;
  }
  return last;
}

export function SequenceEditor({ sequence }: SequenceEditorProps) {
  const router = useRouter();
  const [name, setName] = useState(sequence.name);
  const [description, setDescription] = useState(sequence.description || "");
  const [steps, setSteps] = useState<EditorStep[]>(() =>
    sequence.steps.map((step, i) => ({ ...step, key: `saved-${i}` }))
  );
  const [status, setStatus] = useState(sequence.status);
  const [saving, setSaving] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const hasMessageStep = steps.some((s) => s.type === "message" && s.content?.trim());
  const hasEmptyMessage = steps.some((s) => s.type === "message" && !s.content?.trim());
  const beyondWindow = minutesUntilLastMessage(steps) >= DAY_MINUTES;

  const save = useCallback(
    async (nextStatus: typeof status, message: string) => {
      setError(null);
      setSuccess(null);
      if (nextStatus === "active" && !hasMessageStep) {
        setError("Add at least one message step first");
        return;
      }
      if (nextStatus === "active" && hasEmptyMessage) {
        setError("Write a text for every message step, or remove the empty ones");
        return;
      }
      const result = await updateSequence(sequence.id, {
        name: name.trim(),
        description: description.trim() || null,
        steps: withoutKeys(steps),
        status: nextStatus,
      }).catch(() => ({ error: "Could not save. Check your connection." }));

      if (result.error) {
        setError(result.error);
        return;
      }
      setStatus(nextStatus);
      setSuccess(message);
      setTimeout(() => setSuccess(null), 3000);
    },
    [sequence.id, name, description, steps, hasMessageStep, hasEmptyMessage]
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    await save(status, "Saved");
    setSaving(false);
  }, [save, status]);

  // Pausing must work at once and always, so it leaves unsaved edits alone.
  const toggleStatus = useCallback(async () => {
    setTogglingStatus(true);
    if (status === "active") {
      setError(null);
      setSuccess(null);
      const result = await updateSequence(sequence.id, { status: "paused" }).catch(() => ({
        error: "Could not pause the sequence. Check your connection.",
      }));
      if (result.error) setError(result.error);
      else setStatus("paused");
    } else {
      await save("active", "Active");
    }
    setTogglingStatus(false);
  }, [status, save, sequence.id]);

  const handleDelete = useCallback(async () => {
    setDeleting(true);
    const result = await deleteSequence(sequence.id);
    if (result.error) {
      setError(result.error);
      setDeleting(false);
    } else {
      router.push("/dashboard/sequences");
    }
  }, [sequence.id, router]);

  const addStep = useCallback(
    (index: number, type: "message" | "delay") => {
      const key = crypto.randomUUID();
      const newStep: EditorStep =
        type === "message"
          ? { key, type: "message", content: "" }
          : { key, type: "delay", delayMinutes: 60 };

      const updated = [...steps];
      updated.splice(index, 0, newStep);
      setSteps(updated);
    },
    [steps]
  );

  const updateStep = useCallback(
    (index: number, data: Partial<SequenceStep>) => {
      const updated = [...steps];
      updated[index] = { ...updated[index], ...data };
      setSteps(updated);
    },
    [steps]
  );

  const removeStep = useCallback(
    (index: number) => {
      setSteps(steps.filter((_, i) => i !== index));
    },
    [steps]
  );

  const statusInfo = statusConfig[status];

  return (
    <div className="flex-1 overflow-auto">
      {/* Header */}
      <div className="border-b border-border px-8 py-6">
        <div className="flex items-center gap-4">
          <button
            onClick={() => router.push("/dashboard/sequences")}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="flex-1">
            <div className="flex items-center gap-3">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="text-2xl font-bold bg-transparent border-none outline-none focus:ring-0 p-0"
                placeholder="Sequence name"
              />
              <span
                className={cn(
                  "inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium",
                  statusInfo.classes
                )}
              >
                {statusInfo.label}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={toggleStatus}
              disabled={togglingStatus || saving || !name.trim()}
              className={cn(
                "rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50",
                status === "active"
                  ? "border border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-400 dark:hover:bg-amber-900/20"
                  : "border border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-400 dark:hover:bg-emerald-900/20"
              )}
            >
              {status === "active" ? "Pause" : "Activate"}
            </button>
            <button
              onClick={handleSave}
              disabled={saving || togglingStatus || !name.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? "Saving..." : "Save"}
            </button>
            <button
              onClick={() => setConfirmDelete(true)}
              disabled={deleting}
              className="rounded-lg p-2 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400"
              title="Delete sequence"
            >
              <Trash2 className="h-4 w-4" />
            </button>
            <ConfirmDialog
              open={confirmDelete}
              title="Delete sequence"
              message="Are you sure you want to delete this sequence? This action cannot be undone."
              confirmLabel="Delete"
              destructive
              onConfirm={() => {
                setConfirmDelete(false);
                handleDelete();
              }}
              onCancel={() => setConfirmDelete(false)}
            />
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="px-8 py-6">
        <div className="mx-auto max-w-2xl space-y-6">
          {/* Description */}
          <div>
            <label className="mb-1.5 block text-sm font-medium">
              Description
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What is this sequence for?"
              rows={2}
              className="w-full rounded-lg border border-input bg-background px-4 py-3 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>

          {/* Messages */}
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-400">
              <AlertCircle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}
          {success && (
            <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-900/50 dark:bg-green-900/20 dark:text-green-400">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {success}
            </div>
          )}

          {status === "paused" && (
            <p className="text-sm text-muted-foreground">
              Paused: nothing is sent. Contacts keep their place and go on when
              you activate the sequence again.
            </p>
          )}
          {beyondWindow && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                The waits add up to 24 hours or more. On Instagram, Facebook and
                WhatsApp the later messages only reach contacts who write to you
                again in the meantime; for everyone else the sequence stops there.
              </p>
            </div>
          )}

          {/* Steps */}
          <div>
            <label className="block text-sm font-medium">Steps</label>
            <p className="mb-3 mt-1 text-xs text-muted-foreground">
              On Instagram, Facebook and WhatsApp a message only goes out within 24
              hours of the contact&apos;s last message. Use {"{{first_name}}"} for the
              contact&apos;s first name.
            </p>

            {/* Add button at the top */}
            <AddStepButton onAdd={(type) => addStep(0, type)} />

            {steps.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-8 text-center">
                <p className="text-sm text-muted-foreground">
                  No steps yet. Click the + button above to add your first step.
                </p>
              </div>
            )}

            {steps.map((step, index) => (
              <div key={step.key}>
                <StepCard
                  step={step}
                  index={index}
                  onChange={(data) => updateStep(index, data)}
                  onRemove={() => removeStep(index)}
                />
                <AddStepButton onAdd={(type) => addStep(index + 1, type)} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function StepCard({
  step,
  index,
  onChange,
  onRemove,
}: {
  step: SequenceStep;
  index: number;
  onChange: (data: Partial<SequenceStep>) => void;
  onRemove: () => void;
}) {
  const isMessage = step.type === "message";

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2.5">
          <div
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-md text-white",
              isMessage ? "bg-blue-500" : "bg-purple-500"
            )}
          >
            {isMessage ? (
              <MessageSquare className="h-3.5 w-3.5" />
            ) : (
              <Clock className="h-3.5 w-3.5" />
            )}
          </div>
          <div>
            <p className="text-sm font-medium">
              Step {index + 1}: {isMessage ? "Send Message" : "Wait"}
            </p>
          </div>
        </div>
        <button
          onClick={onRemove}
          className="rounded-lg p-1.5 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-3">
        {isMessage ? (
          <textarea
            value={step.content || ""}
            onChange={(e) => onChange({ content: e.target.value })}
            placeholder="Type your message..."
            rows={3}
            className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        ) : (
          <DelayPicker
            minutes={step.delayMinutes || 60}
            onChange={(delayMinutes) => onChange({ delayMinutes })}
          />
        )}
      </div>
    </div>
  );
}

function DelayPicker({
  minutes,
  onChange,
}: {
  minutes: number;
  onChange: (minutes: number) => void;
}) {
  // Convert minutes to the best unit
  let value: number;
  let unit: "minutes" | "hours" | "days";

  if (minutes >= 1440 && minutes % 1440 === 0) {
    value = minutes / 1440;
    unit = "days";
  } else if (minutes >= 60 && minutes % 60 === 0) {
    value = minutes / 60;
    unit = "hours";
  } else {
    value = minutes;
    unit = "minutes";
  }

  const [localValue, setLocalValue] = useState(value);
  const [localUnit, setLocalUnit] = useState(unit);

  function handleChange(newValue: number, newUnit: string) {
    const multipliers: Record<string, number> = {
      minutes: 1,
      hours: 60,
      days: 1440,
    };
    const totalMinutes = Math.max(1, newValue) * (multipliers[newUnit] || 1);
    onChange(totalMinutes);
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">Wait for</span>
      <input
        type="number"
        min={1}
        value={localValue}
        onChange={(e) => {
          const v = parseInt(e.target.value) || 1;
          setLocalValue(v);
          handleChange(v, localUnit);
        }}
        className="w-20 rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
      />
      <select
        value={localUnit}
        onChange={(e) => {
          setLocalUnit(e.target.value as typeof localUnit);
          handleChange(localValue, e.target.value);
        }}
        className="rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
      >
        <option value="minutes">Minutes</option>
        <option value="hours">Hours</option>
        <option value="days">Days</option>
      </select>
    </div>
  );
}

function AddStepButton({
  onAdd,
}: {
  onAdd: (type: "message" | "delay") => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex justify-center py-2">
      {open ? (
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              onAdd("message");
              setOpen(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
          >
            <MessageSquare className="h-3 w-3" />
            Message
          </button>
          <button
            onClick={() => {
              onAdd("delay");
              setOpen(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
          >
            <Clock className="h-3 w-3" />
            Wait
          </button>
          <button
            onClick={() => setOpen(false)}
            className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          onClick={() => setOpen(true)}
          className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-dashed border-border text-muted-foreground hover:border-primary hover:text-primary transition-colors"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
