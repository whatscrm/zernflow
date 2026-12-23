"use client";

import { Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { slugify, type FlowCondition } from "@/lib/flow-engine/graph";
import {
  FIELD_OPTIONS,
  KEYED_FIELDS,
  OPERATOR_OPTIONS,
  YES_NO_FIELDS,
  needsValue,
  readCondition,
} from "./conditions";
import { SuggestInput, inputClass } from "./fields";
import { useBuilderRows } from "./use-builder-rows";

interface ConditionPanelProps {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
  variables: string[];
}

const PLATFORMS = ["instagram", "facebook", "whatsapp", "telegram", "twitter", "bluesky", "reddit"];

function defaultsFor(field: string): FlowCondition {
  if (YES_NO_FIELDS.includes(field)) return { field, operator: "equals", value: "true" };
  if (field === "platform") return { field, operator: "equals", value: "instagram" };
  if (field === "message") return { field, operator: "contains", value: "" };
  if (KEYED_FIELDS.includes(field)) return { field, key: "", operator: "equals", value: "" };
  return { field, operator: "equals", value: "" };
}

export function ConditionPanel({ data, onChange, variables }: ConditionPanelProps) {
  const conditions = ((data.conditions as FlowCondition[] | undefined) ?? []).map(readCondition);
  const logic = data.logic === "or" ? "or" : "and";
  const save = (next: FlowCondition[]) => onChange({ ...data, conditions: next });

  return (
    <div className="space-y-4">
      {conditions.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Match</span>
          <button
            type="button"
            onClick={() => onChange({ ...data, logic: logic === "and" ? "or" : "and" })}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
              logic === "and" ? "bg-amber-100 text-amber-700" : "bg-blue-100 text-blue-700"
            )}
          >
            {logic === "and" ? "ALL" : "ANY"}
          </button>
          <span className="text-xs text-muted-foreground">conditions</span>
        </div>
      )}

      <div className="space-y-3">
        {conditions.map((condition, index) => (
          <div key={index}>
            {index > 0 && (
              <div className="my-2 flex items-center justify-center">
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase",
                    logic === "and" ? "bg-amber-100 text-amber-600" : "bg-blue-100 text-blue-600"
                  )}
                >
                  {logic}
                </span>
              </div>
            )}
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Condition {index + 1}
                </span>
                <button
                  type="button"
                  aria-label={`Remove condition ${index + 1}`}
                  onClick={() => save(conditions.filter((_, i) => i !== index))}
                  className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              <ConditionEditor
                condition={condition}
                variables={variables}
                onChange={(next) => save(conditions.map((c, i) => (i === index ? next : c)))}
              />
            </div>
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={() => save([...conditions, defaultsFor("tag")])}
        className="flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border py-3 text-sm font-medium text-muted-foreground transition-colors hover:border-amber-400 hover:text-amber-500"
      >
        <Plus className="h-4 w-4" />
        Add Condition
      </button>

      {conditions.length === 0 && (
        <p className="text-center text-xs text-muted-foreground">
          Contacts matching the conditions go to the &ldquo;Yes&rdquo; path, others go to
          &ldquo;No&rdquo;.
        </p>
      )}
    </div>
  );
}

function ConditionEditor({
  condition,
  onChange,
  variables,
}: {
  condition: FlowCondition;
  onChange: (condition: FlowCondition) => void;
  variables: string[];
}) {
  const { rows: tags } = useBuilderRows("tags");
  const { rows: fields } = useBuilderRows("custom_field_definitions");
  const { field, operator, value } = condition;
  const set = (patch: Partial<FlowCondition>) => onChange({ ...condition, ...patch });
  const isYesNo = YES_NO_FIELDS.includes(field);

  return (
    <div className="space-y-2">
      <select
        value={field}
        onChange={(e) => onChange(defaultsFor(e.target.value))}
        className={inputClass}
      >
        {FIELD_OPTIONS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>

      {field === "custom_field" && (
        <SuggestInput
          value={condition.key ?? ""}
          normalize={slugify}
          onChange={(key) => set({ key })}
          suggestions={fields.map((f) => f.slug ?? "")}
          placeholder="Field name, e.g. budget"
        />
      )}
      {field === "variable" && (
        <SuggestInput
          value={condition.key ?? ""}
          normalize={(text) => text.replace(/[{}\s]/g, "")}
          onChange={(key) => set({ key })}
          suggestions={variables}
          placeholder="Variable, e.g. http_status"
        />
      )}

      {field === "tag" ? (
        <>
          <select
            value={operator === "not_equals" ? "not_equals" : "equals"}
            onChange={(e) => set({ operator: e.target.value })}
            className={inputClass}
          >
            <option value="equals">has the tag</option>
            <option value="not_equals">doesn&apos;t have the tag</option>
          </select>
          <SuggestInput
            value={value}
            onChange={(v) => set({ value: v })}
            suggestions={tags.map((t) => t.name ?? "")}
            placeholder="Tag name"
          />
        </>
      ) : isYesNo ? (
        <select
          value={(value === "true") !== (operator === "not_equals") ? "true" : "false"}
          onChange={(e) => set({ operator: "equals", value: e.target.value })}
          className={inputClass}
        >
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      ) : (
        <>
          <select
            value={operator}
            onChange={(e) => set({ operator: e.target.value })}
            className={inputClass}
          >
            {OPERATOR_OPTIONS.filter(
              (o) => field !== "platform" || o.value === "equals" || o.value === "not_equals"
            ).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {field === "platform" ? (
            <select
              value={value}
              onChange={(e) => set({ value: e.target.value })}
              className={inputClass}
            >
              {[...new Set([...PLATFORMS, value])].map((p) => (
                <option key={p} value={p}>
                  {p ? p[0].toUpperCase() + p.slice(1) : "Choose..."}
                </option>
              ))}
            </select>
          ) : (
            needsValue(operator) && (
              <input
                type="text"
                value={value}
                onChange={(e) => set({ value: e.target.value })}
                placeholder="Value..."
                className={inputClass}
              />
            )
          )}
        </>
      )}
      {field === "is_follower" && (
        <p className="text-[11px] text-muted-foreground">
          If Instagram doesn&apos;t say whether they follow you, they go to &ldquo;No&rdquo;.
        </p>
      )}
      {field === "business_hours" && (
        <p className="text-[11px] text-muted-foreground">Set your hours in Settings.</p>
      )}
    </div>
  );
}
