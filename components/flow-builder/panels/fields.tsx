"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const inputClass =
  "w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <label className="mb-2 block text-xs font-semibold text-foreground">{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function InfoBox({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-muted p-4">
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 text-xs text-muted-foreground">{children}</p>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-card p-3">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-input disabled:opacity-40"
      />
      <div>
        <p className="text-sm font-medium text-foreground">{label}</p>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
    </label>
  );
}

/** A text input that suggests existing names but accepts new ones. */
export function SuggestInput({
  value,
  onChange,
  suggestions,
  placeholder,
  normalize = (text) => text,
}: {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  placeholder?: string;
  /** What gets saved for the typed text, e.g. a field's slug. */
  normalize?: (text: string) => string;
}) {
  const listId = useId();
  const [typed, setTyped] = useState(value);
  return (
    <>
      <input
        type="text"
        list={listId}
        // Show the text as typed while it still stands for the saved value
        value={normalize(typed) === value ? typed : value}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(normalize(e.target.value));
        }}
        placeholder={placeholder}
        className={inputClass}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </>
  );
}

export function DurationInput({
  amount,
  unit,
  onChange,
}: {
  amount: number | undefined;
  unit: string;
  onChange: (amount: number | undefined, unit: string) => void;
}) {
  return (
    <div className="flex gap-2">
      <input
        type="number"
        min={1}
        value={amount ?? ""}
        placeholder="None"
        onChange={(e) => {
          const n = parseInt(e.target.value);
          onChange(n > 0 ? n : undefined, unit);
        }}
        className={cn(inputClass, "w-24")}
      />
      <select
        value={unit}
        onChange={(e) => onChange(amount, e.target.value)}
        className={cn(inputClass, "flex-1")}
      >
        <option value="minutes">Minutes</option>
        <option value="hours">Hours</option>
        <option value="days">Days</option>
      </select>
    </div>
  );
}

export function VariablePicker({
  variables,
  onInsert,
}: {
  variables: string[];
  onInsert: (variable: string) => void;
}) {
  return (
    <div className="mt-1.5">
      <p className="text-[11px] text-muted-foreground/60">
        Click to insert. Add a fallback for when it is empty:{" "}
        <code>{"{{first_name|there}}"}</code>. Custom fields work by name, and dot
        paths like <code>{"{{myvar.data.name}}"}</code> read JSON responses.
      </p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {variables.map((variable) => (
          <button
            key={variable}
            type="button"
            onClick={() => onInsert(variable)}
            className="rounded px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950"
          >
            {`{{${variable}}}`}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Textarea with the variables that exist at this step; inserts at the caret. */
export function VariableTextarea({
  value,
  onChange,
  variables = [],
  placeholder,
  rows = 3,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  variables?: string[];
  placeholder?: string;
  rows?: number;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  function insert(variable: string) {
    const token = `{{${variable}}}`;
    const caret = ref.current?.selectionStart ?? value.length;
    onChange(value.slice(0, caret) + token + value.slice(caret));
    // Put the caret after the inserted token once React has rendered it
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(caret + token.length, caret + token.length);
    });
  }

  return (
    <>
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={rows}
        className={cn(inputClass, "resize-y", className)}
      />
      {variables.length > 0 && <VariablePicker variables={variables} onInsert={insert} />}
    </>
  );
}
