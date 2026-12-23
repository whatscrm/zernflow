"use client";

import { Field, InfoBox, inputClass } from "./fields";
import { useBuilderRows } from "./use-builder-rows";

interface PanelProps {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

/** Picks a row by name; keeps a saved id visible even if the row is gone. */
export function RowSelect({
  table,
  value,
  exclude,
  noun,
  onChange,
}: {
  table: "flows" | "sequences";
  value: string;
  exclude?: string;
  noun: string;
  onChange: (id: string, name: string) => void;
}) {
  const { rows, loading, error } = useBuilderRows(table);
  const options = rows.filter((r) => r.id !== exclude);
  return (
    <>
      <select
        value={value}
        disabled={loading}
        onChange={(e) =>
          onChange(e.target.value, options.find((r) => r.id === e.target.value)?.name ?? "")
        }
        className={inputClass}
      >
        <option value="">{loading ? "Loading..." : `Select a ${noun}...`}</option>
        {options.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name} ({r.status})
          </option>
        ))}
        {value && !loading && !options.some((r) => r.id === value) && (
          <option value={value}>Not found in this workspace</option>
        )}
      </select>
      {error && <p className="mt-1 text-xs text-red-500">Could not load the list. Try again.</p>}
      {!loading && !error && options.length === 0 && (
        <p className="mt-1 text-xs text-muted-foreground">There is no other {noun} yet.</p>
      )}
    </>
  );
}

export function EnrollSequencePanel({ data, onChange }: PanelProps) {
  return (
    <div className="space-y-4">
      <InfoBox title="Enroll in Sequence">
        The contact starts receiving the selected sequence when they reach this step.
      </InfoBox>
      <Field label="Sequence" hint="Only active sequences enroll contacts.">
        <RowSelect
          table="sequences"
          noun="sequence"
          value={(data.sequenceId as string) || ""}
          onChange={(sequenceId, sequenceName) => onChange({ ...data, sequenceId, sequenceName })}
        />
      </Field>
    </div>
  );
}
