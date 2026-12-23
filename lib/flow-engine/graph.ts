/**
 * Pure rules about flow graphs, shared by the live engine, the publish check,
 * the canvas and the Test panel. Keeping them in one place is what makes a test
 * run show what customers will really get.
 */
import type { MessageItem, NodeData, FlowNode, FlowEdge } from "./types";
import type { NodeType } from "@/lib/types/database";
import { resolvePath, type Variables } from "./variables";

/**
 * The palette saves actions as { type: "action", data: { actionType } }, while
 * the engine works with the real type. Without this step every palette action
 * (tags, human takeover, waits, A/B splits...) silently did nothing.
 */
export function normalizeNode(node: FlowNode): FlowNode {
  const data = (node.data ?? {}) as Record<string, unknown>;
  if ((node.type as string) !== "action") return { ...node, data: data as unknown as NodeData };
  return {
    ...node,
    type: (typeof data.actionType === "string" ? data.actionType : "addTag") as NodeType,
    data: data as unknown as NodeData,
  };
}

export const normalizeNodes = (nodes: unknown): FlowNode[] =>
  Array.isArray(nodes) ? (nodes as FlowNode[]).filter((n) => n?.id).map(normalizeNode) : [];

// ── Buttons and quick replies as branches ────────────────────────────────────

export interface MessageOption {
  /** Handle on the Send Message node this option leaves from. */
  handle: string;
  title: string;
  payload?: string;
  /** Link buttons open a page; they never come back as a reply. */
  isLink: boolean;
}

export const OPTION_PREFIX = "opt-";

export function newOptionId(): string {
  return Math.random().toString(36).slice(2, 8);
}

export function optionHandle(option: { id?: string }, position: string): string {
  return `${OPTION_PREFIX}${option.id || position}`;
}

export function listOptions(messages: MessageItem[] | undefined): MessageOption[] {
  return (messages ?? []).flatMap((message, m) => {
    const quick = (message.quickReplies ?? []).map((q, i) => ({
      handle: optionHandle(q, `q${m}.${i}`),
      title: q.title ?? "",
      payload: q.payload,
      isLink: false,
    }));
    const buttons = [
      ...(message.buttons ?? []).map((b, i) => ({ b, at: `b${m}.${i}` })),
      ...(message.carousel?.elements ?? []).flatMap((el, c) =>
        (el.buttons ?? []).map((b, i) => ({ b, at: `c${m}.${c}.${i}` }))
      ),
    ].map(({ b, at }) => ({
      handle: optionHandle(b, at),
      title: b.title ?? "",
      payload: b.payload,
      isLink: b.type === "url",
    }));
    return [...quick, ...buttons];
  });
}

const PAYLOAD_PREFIX = "zf";

/**
 * Payload carried by a button that has its own branch, so a tap days later
 * still works. The flow id is packed: Telegram allows 64 bytes in total.
 */
export function encodeOptionPayload(flowId: string, nodeId: string, handle: string): string {
  const bytes = flowId.replace(/-/g, "").match(/../g) ?? [];
  const packed = btoa(String.fromCharCode(...bytes.map((h) => parseInt(h, 16))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return [PAYLOAD_PREFIX, packed, nodeId, handle.slice(OPTION_PREFIX.length)].join(":");
}

export function decodeOptionPayload(payload: string | undefined) {
  const parts = payload?.split(":");
  if (!parts || parts.length !== 4 || parts[0] !== PAYLOAD_PREFIX) return null;
  const [, packed, nodeId, option] = parts;
  if (!/^[\w-]{22}$/.test(packed)) return null;
  const hex = Array.from(atob(packed.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0).toString(16).padStart(2, "0")
  ).join("");
  const flowId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return { flowId, nodeId, handle: `${OPTION_PREFIX}${option}` };
}

/** Which option a reply picked: the tapped button, its label typed out, or its number. */
export function matchOption(
  options: MessageOption[],
  reply: { text?: string; payload?: string }
): MessageOption | null {
  const selectable = options.filter((o) => !o.isLink);
  if (reply.payload) {
    const decoded = decodeOptionPayload(reply.payload);
    const byPayload = selectable.find((o) =>
      decoded ? o.handle === decoded.handle : !!o.payload && o.payload === reply.payload
    );
    if (byPayload) return byPayload;
  }
  const text = reply.text?.trim().toLowerCase();
  if (!text) return null;
  const byTitle = selectable.find((o) => o.title.trim().toLowerCase() === text);
  if (byTitle) return byTitle;
  // Text-only platforms list the options as "1. ...", "2. ..."
  return /^\d{1,2}$/.test(text) ? (options[Number(text) - 1] ?? null) : null;
}

// ── Edges ────────────────────────────────────────────────────────────────────

/** Handles that are never the plain "next step" of a node. */
const isBranchHandle = (handle: string) =>
  handle.startsWith(OPTION_PREFIX) || handle === "no_reply";

/** First edge leaving one of `handles`; plain edges only when none was asked for. */
export function findNextEdge(
  edges: FlowEdge[],
  nodeId: string,
  handles?: string[]
): FlowEdge | undefined {
  const outgoing = edges.filter((e) => e.source === nodeId);
  if (!handles) return outgoing.find((e) => !e.sourceHandle || !isBranchHandle(e.sourceHandle));
  return (
    outgoing.find((e) => e.sourceHandle && handles.includes(e.sourceHandle)) ??
    // Graphs drawn before a node had separate handles
    outgoing.find((e) => !e.sourceHandle)
  );
}

export const hasEdgeFrom = (edges: FlowEdge[], nodeId: string, handle: string) =>
  edges.some((e) => e.source === nodeId && e.sourceHandle === handle);

/** The builder draws Yes/No as "yes"/"no"; imported flows may say "true"/"false". */
export const conditionHandles = (passed: boolean) => (passed ? ["yes", "true"] : ["no", "false"]);

export const DEFAULT_SPLIT_PATHS = [
  { name: "A", weight: 50 },
  { name: "B", weight: 50 },
];

export function pickSplitPath(paths: Array<{ name: string; weight: number }> | undefined) {
  const usable = paths?.length ? paths : DEFAULT_SPLIT_PATHS;
  const total = usable.reduce((sum, p) => sum + Math.max(0, p.weight || 0), 0);
  let index = 0;
  if (total > 0) {
    let remaining = Math.random() * total;
    index = usable.findIndex((p) => (remaining -= Math.max(0, p.weight || 0)) < 0);
    if (index < 0) index = usable.length - 1;
  }
  return { ...usable[index], handles: [`split-${index}`, usable[index].name] };
}

// ── Conditions ───────────────────────────────────────────────────────────────

export interface FlowCondition {
  field: string;
  /** Which custom field or variable, for those two kinds. */
  key?: string;
  operator: string;
  value: string;
}

export interface ConditionEnv {
  platform?: string;
  isSubscribed: boolean;
  tags: string[];
  customFields: Record<string, string>;
  variables: Variables;
  withinBusinessHours: boolean;
  isFollower?: boolean;
}

export function evaluateConditions(
  conditions: FlowCondition[] | undefined,
  logic: string | undefined,
  env: ConditionEnv
): boolean {
  // An unconfigured condition must not wave everyone through the "Yes" path.
  if (!conditions?.length) return false;
  const results = conditions.map((c) => evaluateOne(c, env));
  return logic === "or" ? results.some(Boolean) : results.every(Boolean);
}

function evaluateOne(c: FlowCondition, env: ConditionEnv): boolean {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

  if (c.field === "tag" || c.field === "has_tag") {
    const has = env.tags.some((t) => same(t, c.value ?? ""));
    return c.operator === "not_equals" ? !has : has;
  }
  return compare(fieldValue(c, env), c.operator, c.value ?? "");
}

function fieldValue(c: FlowCondition, env: ConditionEnv): string | undefined {
  const { field } = c;
  if (field === "platform") return env.platform;
  if (field === "is_subscribed") return String(env.isSubscribed);
  if (field === "business_hours") return String(env.withinBusinessHours);
  if (field === "is_follower") {
    return env.isFollower === undefined ? undefined : String(env.isFollower);
  }
  if (field.startsWith("tag:")) {
    const name = field.slice(4).toLowerCase();
    return String(env.tags.some((t) => t.toLowerCase() === name));
  }
  if (field === "message") return stringify(env.variables.message);
  if (field === "variable") return stringify(resolvePath(env.variables, c.key ?? ""));
  if (field.startsWith("variable:")) return stringify(resolvePath(env.variables, field.slice(9)));
  if (field === "custom_field") return env.customFields[c.key ?? ""];
  return env.customFields[field];
}

const stringify = (v: unknown): string | undefined =>
  v === undefined || v === null ? undefined : typeof v === "object" ? JSON.stringify(v) : String(v);

function compare(actual: string | undefined, operator: string, expected: string): boolean {
  const a = (actual ?? "").trim().toLowerCase();
  const b = expected.trim().toLowerCase();
  switch (operator) {
    case "equals":
      return actual !== undefined && a === b;
    case "not_equals":
      return a !== b;
    case "contains":
      return b !== "" && a.includes(b);
    case "exists":
      return a !== "";
    case "not_exists":
      return a === "";
    case "gt":
      return a !== "" && b !== "" && Number(a) > Number(b);
    case "lt":
      return a !== "" && b !== "" && Number(a) < Number(b);
    default:
      return false;
  }
}

// ── Durations ────────────────────────────────────────────────────────────────

const UNIT_MS: Record<string, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

export function durationMs(amount: unknown, unit: string | undefined, fallbackMs: number): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return fallbackMs;
  return n * (UNIT_MS[unit ?? "minutes"] ?? UNIT_MS.minutes);
}

// ── Answers to Ask Question ──────────────────────────────────────────────────

export type AnswerType = "text" | "email" | "phone" | "number";

/** The usable answer inside a reply, or null when there is none. */
export function parseAnswer(text: string | undefined, type: AnswerType | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  switch (type) {
    case "email":
      return trimmed.match(/[^\s@<>,;:"']+@[^\s@<>,;:"']+\.[\p{L}]{2,}/u)?.[0].toLowerCase() ?? null;
    case "phone": {
      const candidate = trimmed.match(/\+?[\d][\d\s().-]{5,}\d/)?.[0];
      const digits = candidate?.replace(/\D/g, "") ?? "";
      return digits.length >= 7 && digits.length <= 15
        ? `${candidate!.startsWith("+") ? "+" : ""}${digits}`
        : null;
    }
    case "number":
      return trimmed.replace(/(\d)[,\s](?=\d{3}\b)/g, "$1").match(/-?\d+(?:\.\d+)?/)?.[0] ?? null;
    default:
      return trimmed;
  }
}

export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
}

// ── Publish check ────────────────────────────────────────────────────────────

export interface FlowProblem {
  nodeId?: string;
  message: string;
}

/** Problems that would make a published flow silent, or answer people by accident. */
/** Text the templates leave for the user to fill in; customers must never see it. */
const PLACEHOLDER = /\[(?:your |link to |amount\]|time and cost\])[^\]"]*\]?|https?:\/\/(?:www\.)?example\.com[^"\s\\]*/i;

export function validateFlow(rawNodes: unknown, rawEdges: unknown): FlowProblem[] {
  const nodes = normalizeNodes(rawNodes);
  const edges = (Array.isArray(rawEdges) ? rawEdges : []) as FlowEdge[];
  const triggers = nodes.filter((n) => n.type === "trigger");
  const problems: FlowProblem[] = [];

  if (triggers.length === 0) problems.push({ message: "Add a trigger so the flow can start." });

  for (const node of nodes) {
    const data = node.data as unknown as Record<string, any>;
    const problem = (message: string) => problems.push({ nodeId: node.id, message });
    const leftover = JSON.stringify(data).match(PLACEHOLDER);
    if (leftover) problem(`Replace the example text "${leftover[0]}" with your own.`);
    switch (node.type) {
      case "trigger": {
        const next = findNextEdge(edges, node.id);
        const first = nodes.find((n) => n.id === next?.target);
        if (!first) problem("Connect the trigger to a next step.");
        const type = data.triggerType ?? "keyword";
        const words = ((data.keywords ?? data.config?.keywords ?? []) as Array<any>).filter((k) =>
          (typeof k === "string" ? k : k?.value)?.trim()
        );
        if ((type === "keyword" || (type === "comment_keyword" && !data.anyComment)) && !words.length) {
          problem("Add at least one keyword to the trigger.");
        }
        if ((type === "postback" || type === "quick_reply") && !data.payload?.trim()) {
          problem("Set the payload this trigger listens for.");
        }
        if (type === "ref_link" && !data.ref?.trim()) problem("Set the link's ref code.");
        if (type === "comment_keyword" && first?.type === "sendMessage") {
          const message = (first.data as unknown as { messages?: MessageItem[] }).messages?.[0];
          if (message && !message.text?.trim() && !message.carousel) {
            problems.push({
              nodeId: first.id,
              message: "A comment can only be answered with text first. Add text to the first message.",
            });
          }
        }
        break;
      }
      case "sendMessage": {
        const messages = (data.messages ?? []) as MessageItem[];
        if (!messages.some(hasContent)) problem("A Send Message step is empty.");
        break;
      }
      case "delay":
        if (data.waitUntil === "") {
          problem("A Delay step has no date.");
        }
        break;
      case "askQuestion":
        if (!data.question?.trim()) problem("An Ask Question step has no question.");
        break;
      case "commentReply":
      case "privateReply":
        if (!data.text?.trim()) problem("A comment reply step has no text.");
        break;
      case "condition":
        if (!data.conditions?.length) problem("A Condition step has no conditions.");
        for (const c of (data.conditions ?? []) as FlowCondition[]) {
          if (c.field === "tag" && !c.value?.trim() && !c.key?.trim()) {
            problem("A tag condition has no tag name.");
          }
          if ((c.field === "custom_field" || c.field === "variable") && !c.key?.trim()) {
            problem("A condition has no field name.");
          }
        }
        break;
      case "addTag":
      case "removeTag":
        if (!data.tagName?.trim()) problem("A tag step has no tag name.");
        break;
      case "setCustomField":
        if (!data.fieldSlug?.trim()) problem("A Set Field step has no field name.");
        break;
      case "goToFlow":
        if (!data.flowId) problem("A Go To Flow step has no target flow.");
        break;
      case "enrollSequence":
        if (!data.sequenceId) problem("An Enroll in Sequence step has no sequence.");
        break;
      case "httpRequest":
        if (!data.url?.trim()) problem("An HTTP Request step has no URL.");
        break;
    }
  }
  return problems;
}

export function hasContent(message: MessageItem): boolean {
  return !!(
    message.text?.trim() ||
    message.mediaUrl?.trim() ||
    message.imageUrl?.trim() ||
    message.carousel?.elements?.some((e) => e.title?.trim())
  );
}
