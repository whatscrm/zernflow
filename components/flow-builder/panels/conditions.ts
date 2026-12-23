import type { FlowCondition } from "@/lib/flow-engine/graph";

export const FIELD_OPTIONS = [
  { value: "tag", label: "Tag" },
  { value: "custom_field", label: "Custom field" },
  { value: "message", label: "Message text" },
  { value: "platform", label: "Platform" },
  { value: "is_follower", label: "Follows you (Instagram)" },
  { value: "is_subscribed", label: "Is subscribed" },
  { value: "business_hours", label: "Within business hours" },
  { value: "variable", label: "Variable" },
];

export const YES_NO_FIELDS = ["is_follower", "is_subscribed", "business_hours"];
export const KEYED_FIELDS = ["custom_field", "variable"];

export const OPERATOR_OPTIONS = [
  { value: "equals", label: "is" },
  { value: "not_equals", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "exists", label: "has any value" },
  { value: "not_exists", label: "is empty" },
  { value: "gt", label: "is greater than" },
  { value: "lt", label: "is less than" },
];

export const needsValue = (operator: string) => operator !== "exists" && operator !== "not_exists";

/** Older and imported flows put the tag, field or variable name inside `field`. */
export function readCondition(c: FlowCondition): FlowCondition {
  const base = { ...c, value: String(c.value ?? ""), operator: c.operator || "equals" };
  if (c.field === "has_tag") return { ...base, field: "tag" };
  if (c.field?.startsWith("tag:")) {
    const has = (base.value !== "false") !== (base.operator === "not_equals");
    return { field: "tag", operator: has ? "equals" : "not_equals", value: c.field.slice(4) };
  }
  if (c.field?.startsWith("variable:")) {
    return { ...base, field: "variable", key: c.field.slice(9) };
  }
  if (FIELD_OPTIONS.some((f) => f.value === c.field)) return base;
  return { ...base, field: "custom_field", key: c.field ?? "" };
}

export function describeCondition(raw: FlowCondition): string {
  const c = readCondition(raw);
  if (c.field === "tag") {
    return `${c.operator === "not_equals" ? "doesn't have" : "has"} tag ${c.value || "?"}`;
  }
  const label = KEYED_FIELDS.includes(c.field)
    ? c.key || "?"
    : (FIELD_OPTIONS.find((f) => f.value === c.field)?.label ?? c.field);
  if (YES_NO_FIELDS.includes(c.field)) {
    const yes = (c.value === "true") !== (c.operator === "not_equals");
    return `${label}: ${yes ? "yes" : "no"}`;
  }
  const operator = OPERATOR_OPTIONS.find((o) => o.value === c.operator)?.label ?? c.operator;
  return `${label} ${operator}${needsValue(c.operator) ? ` ${c.value || "?"}` : ""}`;
}
