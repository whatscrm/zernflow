/**
 * Dry run of a flow for the Test panel. It walks the draft with the same rules
 * as the live engine but keeps everything in memory: nothing is sent, saved or
 * requested. Runs in the browser, so it must only import browser-safe modules.
 */
import { buildDesiredTriggers } from "@/lib/flow-triggers";
import { matchGlobalKeyword } from "@/lib/keywords";
import type { Platform } from "@/lib/types/database";
import {
  OPTION_PREFIX,
  conditionHandles,
  decodeOptionPayload,
  durationMs,
  encodeOptionPayload,
  evaluateConditions,
  findNextEdge,
  hasContent,
  hasEdgeFrom,
  listOptions,
  matchOption,
  normalizeNodes,
  parseAnswer,
  pickSplitPath,
  slugify,
  type FlowCondition,
} from "./graph";
import {
  DEFAULT_REPLY_COOLDOWN_HOURS,
  isPlainTextMessage,
  matchExplicitTrigger,
  matchCommentTrigger,
  triggerConfig,
  type Trigger,
} from "./trigger-matcher";
import type {
  AiResponseNodeData,
  AskQuestionNodeData,
  DelayNodeData,
  FlowEdge,
  FlowNode,
  GoToFlowNodeData,
  HttpRequestNodeData,
  IncomingMessage,
  MessageItem,
  PrivateReplyNodeData,
  SendMessageNodeData,
  SmartDelayNodeData,
} from "./types";
import { firstNameOf, interpolate, interpolateDeep, interpolateUrl, type Variables } from "./variables";

// ── Types ────────────────────────────────────────────────────────────────────

/** Stands in for the flow's id inside button payloads. */
const TEST_FLOW_ID = "00000000-0000-4000-8000-000000000000";
const MAX_STEPS = 50;
const WINDOW_MS = 24 * 3_600_000;
const WINDOWED: Platform[] = ["instagram", "facebook", "whatsapp"];

export type SimulationInput =
  | { kind: "message"; text: string }
  | { kind: "comment"; text: string; postId?: string }
  | { kind: "story_reply"; text: string }
  | { kind: "story_mention" }
  | { kind: "ref_link"; ref: string }
  | { kind: "button"; payload: string; title?: string };

export interface SimulatedPerson {
  name: string;
  username: string;
  platform: Platform;
  tags: string[];
  customFields: Record<string, string>;
  isSubscribed: boolean;
  /** Undefined: Instagram would not tell. */
  isFollower?: boolean;
  /** Never wrote before, so a welcome trigger applies. */
  isNew: boolean;
  withinBusinessHours: boolean;
  /** Pretend the AI finds no answer and hands the chat to a person. */
  aiHandsOff: boolean;
}

export const DEFAULT_PERSON: SimulatedPerson = {
  name: "Alex Morgan",
  username: "alexmorgan",
  platform: "instagram",
  tags: [],
  customFields: {},
  isSubscribed: true,
  isNew: true,
  withinBusinessHours: true,
  aiHandsOff: false,
};

export interface SimulatedOption {
  title: string;
  isLink: boolean;
  url?: string;
  /** What a tap would send back; none when the button does nothing in this flow. */
  payload?: string;
}

export type SimulationStep = { nodeId?: string } & (
  /** What the customer did. */
  | { kind: "customer"; text: string }
  /** What the customer would receive. */
  | {
      kind: "message";
      text?: string;
      media?: { type: string; url: string };
      cards?: Array<{ title: string; subtitle?: string; imageUrl?: string }>;
      options: SimulatedOption[];
      via: "dm" | "private_reply" | "public_reply";
      /** The text is made up; the live flow asks the AI. */
      simulated?: boolean;
    }
  /** Something the flow did or decided; `simulated` when the live flow would call out. */
  | { kind: "event"; label: string; detail?: string; simulated?: boolean }
  /** Something the live flow could not do. */
  | { kind: "problem"; text: string }
);

export type SimulationStatus =
  /** No flow is running; the next message is checked against the triggers. */
  | "idle"
  | "waiting"
  /** A person took over: automation stays silent. */
  | "handed_off";

export interface Simulation {
  status: SimulationStatus;
  steps: SimulationStep[];
  person: SimulatedPerson;
  /** The node waiting for a reply. */
  waitingAt: string | null;
  variables: Variables;
  /** Time that passed since the customer last wrote. */
  silentMs: number;
  /** Set while the only allowed message is the one private reply to a comment. */
  comment: "unanswered" | "used" | null;
  /** The run continued because a timer ended, not because the customer wrote. */
  unprompted: boolean;
  defaultReplied: boolean;
}

export interface SimulatedFlow {
  nodes: unknown;
  edges: unknown;
}

interface Graph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

// ── Public API ───────────────────────────────────────────────────────────────

export function newSimulation(person: Partial<SimulatedPerson> = {}): Simulation {
  return {
    status: "idle",
    steps: [],
    person: { ...DEFAULT_PERSON, ...person },
    waitingAt: null,
    variables: {},
    silentMs: 0,
    comment: null,
    unprompted: false,
    defaultReplied: false,
  };
}

/** The customer does something: writes, taps a button, comments, replies to a story... */
export function simulateInput(
  flow: SimulatedFlow,
  previous: Simulation,
  input: SimulationInput
): Simulation {
  const sim = structuredClone(previous);
  const graph = toGraph(flow);
  sim.steps.push({ kind: "customer", text: describeInput(input) });

  if (input.kind === "comment") {
    simulateComment(graph, sim, input);
    return sim;
  }

  // Any message opens Meta's 24-hour window.
  sim.silentMs = 0;
  sim.comment = null;
  sim.unprompted = false;
  const isNew = sim.person.isNew;
  sim.person.isNew = false;
  const message = toMessage(input);

  const control = matchGlobalKeyword(message.text, [], sim.person.isSubscribed);
  if (control === "unsubscribe" || control === "subscribe") {
    sim.person.isSubscribed = control === "subscribe";
    if (control === "unsubscribe") settle(sim);
    event(sim, control === "subscribe" ? "Opted back in" : "Opted out", {
      detail: "This word always works, whatever the flow says.",
    });
    return sim;
  }
  if (sim.status === "handed_off") {
    event(sim, "No automatic reply", { detail: "A person has taken over this conversation." });
    return sim;
  }

  if (continueWithReply(graph, sim, message)) return sim;

  // A button of an earlier message in this flow.
  const pressed = decodeOptionPayload(message.postbackPayload);
  if (pressed && hasEdgeFrom(graph.edges, pressed.nodeId, pressed.handle)) {
    begin(sim, message);
    walk(graph, sim, targetOf(graph, findNextEdge(graph.edges, pressed.nodeId, [pressed.handle])));
    return sim;
  }

  const { trigger, reason } = matchDirectMessage(triggersOf(graph), sim, message, isNew);
  if (!trigger) event(sim, "No automatic reply", { detail: reason });
  else startAt(graph, sim, trigger, message);
  return sim;
}

/** The customer stays silent until the waiting step gives up. */
export function simulateNoReply(flow: SimulatedFlow, previous: Simulation): Simulation {
  const sim = structuredClone(previous);
  const graph = toGraph(flow);
  const node = graph.nodes.find((n) => n.id === sim.waitingAt);
  if (sim.status !== "waiting" || !node) return sim;

  const ms = timeoutOf(node);
  if (!ms) {
    event(sim, "Still waiting", {
      nodeId: node.id,
      detail: "This step has no time limit, so without a reply nothing more happens.",
    });
    return sim;
  }
  event(sim, `No reply for ${formatDuration(ms)}`, { nodeId: node.id });
  sim.silentMs += ms;
  sim.unprompted = true;
  followTimeout(graph, sim, node);
  return sim;
}

/** How long the waiting step waits; 0 when it has no limit. */
export function waitingTimeout(flow: SimulatedFlow, sim: Simulation): number {
  const node = toGraph(flow).nodes.find((n) => n.id === sim.waitingAt);
  return node ? timeoutOf(node) : 0;
}

export function formatDuration(ms: number): string {
  const units: Array<[number, string]> = [
    [86_400_000, "day"],
    [3_600_000, "hour"],
    [60_000, "minute"],
    [1000, "second"],
  ];
  const [size, name] = units.find(([unit]) => ms >= unit && ms % unit === 0) ?? [1000, "second"];
  const n = Math.round(ms / size);
  return `${n} ${name}${n === 1 ? "" : "s"}`;
}

// ── Starting ─────────────────────────────────────────────────────────────────

const toGraph = (flow: SimulatedFlow): Graph => ({
  nodes: normalizeNodes(flow.nodes),
  edges: (Array.isArray(flow.edges) ? flow.edges : []) as FlowEdge[],
});

const targetOf = (graph: Graph, edge: FlowEdge | undefined) =>
  edge && graph.nodes.find((n) => n.id === edge.target);

/** The trigger rows publishing would create, in the order the live matcher sees them. */
const triggersOf = (graph: Graph): Trigger[] =>
  buildDesiredTriggers(graph.nodes as unknown as Array<Record<string, unknown>>, TEST_FLOW_ID)
    .map((row, i) => ({ ...row, id: `t${i}`, created_at: "" }) as Trigger)
    .sort((a, b) => b.priority - a.priority);

function toMessage(input: Exclude<SimulationInput, { kind: "comment" }>): IncomingMessage {
  switch (input.kind) {
    case "message":
      return { text: input.text };
    case "story_reply":
      return { text: input.text, storyReply: true };
    case "story_mention":
      return { storyMention: true };
    case "ref_link":
      return { ref: input.ref };
    case "button":
      return { text: input.title, postbackPayload: input.payload };
  }
}

function describeInput(input: SimulationInput): string {
  switch (input.kind) {
    case "message":
      return input.text;
    case "comment":
      return `Comments: ${input.text}`;
    case "story_reply":
      return `Replies to your story: ${input.text}`;
    case "story_mention":
      return "Mentions you in their story";
    case "ref_link":
      return `Opens your link (ref: ${input.ref})`;
    case "button":
      return `Taps: ${input.title || input.payload}`;
  }
}

function matchDirectMessage(
  triggers: Trigger[],
  sim: Simulation,
  message: IncomingMessage,
  isNew: boolean
): { trigger?: Trigger; reason?: string } {
  const explicit = matchExplicitTrigger(triggers, message);
  if (explicit) return { trigger: explicit };
  if (!isPlainTextMessage(message)) return { reason: "No trigger of this flow matches." };

  const welcome = triggers.find((t) => t.type === "welcome");
  const fallback = triggers.find((t) => t.type === "default");
  if (!welcome && !fallback) return { reason: "No trigger of this flow matches this message." };
  if (!sim.person.isSubscribed) {
    return { reason: "This person opted out, so only things they ask for get a reply." };
  }
  if (sim.status === "waiting") {
    return { reason: "The flow is still waiting for an answer to its last message." };
  }
  if (welcome && isNew) return { trigger: welcome };
  if (!fallback) return { reason: "The welcome trigger only answers someone's very first message." };

  const hours = triggerConfig(fallback).cooldownHours ?? DEFAULT_REPLY_COOLDOWN_HOURS;
  if (hours > 0 && sim.defaultReplied) {
    return { reason: `The default reply is sent at most once every ${hours} hours per person.` };
  }
  sim.defaultReplied = true;
  return { trigger: fallback };
}

const TRIGGER_NAMES: Record<string, string> = {
  keyword: "Keyword",
  postback: "Button",
  quick_reply: "Quick reply",
  welcome: "First message",
  default: "Default reply",
  comment_keyword: "Comment",
  story_reply: "Story reply",
  story_mention: "Story mention",
  ref_link: "Link",
};

/** Variables a new run starts with. */
function begin(sim: Simulation, message: IncomingMessage) {
  const { person } = sim;
  sim.variables = {
    ...person.customFields,
    name: person.name,
    first_name: firstNameOf(person.name) ?? "",
    username: person.username,
    ...(sim.variables.email ? { email: sim.variables.email } : {}),
    ...(message.text ? { message: message.text } : {}),
  };
  settle(sim);
}

function startAt(
  graph: Graph,
  sim: Simulation,
  trigger: Trigger,
  message: IncomingMessage,
  extra: Variables = {}
) {
  const nodeId = triggerConfig(trigger).nodeId!;
  const first = targetOf(graph, findNextEdge(graph.edges, nodeId));
  begin(sim, message);
  Object.assign(sim.variables, extra);
  event(sim, `Trigger matched: ${TRIGGER_NAMES[trigger.type] ?? trigger.type}`, { nodeId });
  if (first) walk(graph, sim, first);
  else problem(sim, "This trigger is not connected to a next step.", nodeId);
}

function simulateComment(
  graph: Graph,
  sim: Simulation,
  input: Extract<SimulationInput, { kind: "comment" }>
) {
  const triggers = triggersOf(graph).filter((t) => t.type === "comment_keyword");
  const trigger = matchCommentTrigger(triggers, { text: input.text, postId: input.postId ?? "" });
  if (!trigger) {
    event(sim, "No automatic reply", { detail: "No comment trigger of this flow matches." });
    return;
  }
  if (sim.status === "handed_off") {
    problem(sim, "A person has taken over this conversation, so no DM goes out.");
    return;
  }
  const { person } = sim;
  const before = sim.steps.length;
  sim.comment = "unanswered";
  sim.unprompted = false;
  sim.silentMs = 0;
  const commentVariables = {
    comment_id: "test-comment",
    post_id: input.postId || "test-post",
    comment_text: input.text,
    commenter_name: person.name,
  };
  const config = triggerConfig(trigger);
  startAt(graph, sim, trigger, { text: input.text }, commentVariables);

  const added = sim.steps.slice(before);
  const sent = added.some((s) => s.kind === "message" && s.via !== "public_reply");
  const failed = added.some((s) => s.kind === "problem");
  // "Check your DMs" is only true once the DM went out.
  if (config.replyText?.trim() && (sent || !failed)) {
    sim.steps.push({
      kind: "message",
      nodeId: config.nodeId,
      via: "public_reply",
      options: [],
      text: interpolate(pickLine(config.replyText), {
        ...commentVariables,
        first_name: firstNameOf(person.name) ?? "",
        name: person.name,
        username: person.username,
      }),
    });
  }
}

// ── Replies to a waiting step ────────────────────────────────────────────────

/** False when the message is not an answer to the waiting step. */
function continueWithReply(graph: Graph, sim: Simulation, message: IncomingMessage): boolean {
  if (sim.status !== "waiting") return false;
  const node = graph.nodes.find((n) => n.id === sim.waitingAt);
  if (!node) {
    settle(sim);
    return false;
  }
  const target = decodeOptionPayload(message.postbackPayload);
  if (target && target.nodeId !== node.id) return false;

  const proceed = (handles?: string[]) => {
    settle(sim);
    if (message.text) sim.variables.message = message.text;
    walk(graph, sim, targetOf(graph, findNextEdge(graph.edges, node.id, handles)));
    return true;
  };

  if (node.type === "sendMessage") {
    const chosen = matchOption(listOptions((node.data as SendMessageNodeData).messages), {
      text: message.text,
      payload: message.postbackPayload,
    });
    if (chosen && hasEdgeFrom(graph.edges, node.id, chosen.handle)) return proceed([chosen.handle]);
    return (chosen || message.text) && findNextEdge(graph.edges, node.id) ? proceed() : false;
  }

  if (node.type === "askQuestion") {
    const data = node.data as unknown as AskQuestionNodeData;
    const answer = parseAnswer(message.text, data.answerType);
    const key = `retries_${node.id}`;
    if (message.text) sim.variables.message = message.text;
    if (answer === null) {
      const retries = Number(sim.variables[key] ?? 0);
      if (retries < (data.maxRetries ?? 2)) {
        sim.variables[key] = retries + 1;
        event(sim, `Not a valid ${data.answerType ?? "answer"}, asking again`, { nodeId: node.id });
        send(sim, node, { text: data.retryMessage?.trim() || data.question });
        return true;
      }
      event(sim, "Still no valid answer", { nodeId: node.id });
      followTimeout(graph, sim, node);
      return true;
    }
    delete sim.variables[key];
    sim.variables.answer = answer;
    if (data.saveTo?.trim()) setField(sim, data.saveTo, answer, node.id);
    if (data.answerType === "email") sim.variables.email = answer;
    return proceed();
  }
  return proceed();
}

function followTimeout(graph: Graph, sim: Simulation, node: FlowNode) {
  settle(sim);
  if (hasEdgeFrom(graph.edges, node.id, "no_reply")) {
    walk(graph, sim, targetOf(graph, findNextEdge(graph.edges, node.id, ["no_reply"])));
  } else if (node.type === "askQuestion" || node.type === "sendMessage") {
    event(sim, "Flow finished");
  } else {
    walk(graph, sim, targetOf(graph, findNextEdge(graph.edges, node.id)));
  }
}

function timeoutOf(node: FlowNode): number {
  if (node.type === "sendMessage") return 0;
  const { timeout, timeoutUnit } = node.data as Partial<SmartDelayNodeData>;
  return Number(timeout) > 0 ? durationMs(timeout, timeoutUnit ?? "hours", 0) : 0;
}

// ── Walking the graph ────────────────────────────────────────────────────────

/** "stop": waiting, handed over, or the live flow would end here. */
type Outcome = "stop" | string[] | undefined;

function walk(graph: Graph, sim: Simulation, start: FlowNode | undefined) {
  let node = start;
  for (let steps = 0; node; steps++) {
    if (steps >= MAX_STEPS) {
      problem(sim, `Stopped after ${MAX_STEPS} steps without a pause. Is this a loop?`, node.id);
      return;
    }
    const outcome = runNode(graph, sim, node);
    if (outcome === "stop") return;
    node = targetOf(graph, findNextEdge(graph.edges, node.id, outcome));
  }
  event(sim, "Flow finished");
}

function wait(sim: Simulation, node: FlowNode): "stop" {
  sim.status = "waiting";
  sim.waitingAt = node.id;
  return "stop";
}

function settle(sim: Simulation) {
  sim.status = "idle";
  sim.waitingAt = null;
}

function runNode(graph: Graph, sim: Simulation, node: FlowNode): Outcome {
  const data = node.data as unknown as Record<string, unknown>;
  const nodeId = node.id;
  const str = (key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");

  switch (node.type) {
    case "sendMessage":
      return runSendMessage(graph, sim, node);
    case "askQuestion":
      delete sim.variables[`retries_${nodeId}`];
      return send(sim, node, { text: str("question") }) ? wait(sim, node) : "stop";
    case "smartDelay":
      return wait(sim, node);
    case "delay": {
      const d = node.data as DelayNodeData;
      const fixed = d.waitUntilUtc ?? d.waitUntil;
      const ms = fixed
        ? new Date(fixed).getTime() - Date.now()
        : durationMs(d.duration ?? 0, d.unit, 0);
      if (!Number.isFinite(ms) || ms <= 0) return;
      event(sim, `Waits ${formatDuration(ms)}`, { nodeId, detail: "Skipped in this test." });
      sim.silentMs += ms;
      // The live engine waits out very short delays without parking the flow.
      if (ms > 10_000) sim.unprompted = true;
      return;
    }
    case "condition": {
      const conditions = (data.conditions ?? []) as FlowCondition[];
      const { person } = sim;
      const passed = evaluateConditions(conditions, str("logic"), {
        platform: person.platform,
        isSubscribed: person.isSubscribed,
        tags: person.tags,
        customFields: person.customFields,
        variables: sim.variables,
        withinBusinessHours: person.withinBusinessHours,
        isFollower: person.isFollower,
      });
      event(sim, `Condition: ${passed ? "Yes" : "No"}`, {
        nodeId,
        detail: conditions
          .map((c) => [c.field, c.key, c.operator, c.value].filter(Boolean).join(" ").replace(/_/g, " "))
          .join(str("logic") === "or" ? " or " : " and "),
      });
      return conditionHandles(passed);
    }
    case "abSplit": {
      const path = pickSplitPath(data.paths as Array<{ name: string; weight: number }> | undefined);
      event(sim, `A/B split: path ${path.name}`, { nodeId, detail: "Picked at random." });
      return path.handles;
    }
    case "addTag":
    case "removeTag": {
      const name = interpolate(str("tagName"), sim.variables).trim();
      if (!name) return void problem(sim, "This tag step has no tag name.", nodeId);
      const others = sim.person.tags.filter((t) => t !== name);
      sim.person.tags = node.type === "addTag" ? [...others, name] : others;
      return void event(sim, `${node.type === "addTag" ? "Adds" : "Removes"} tag "${name}"`, { nodeId });
    }
    case "setCustomField":
      return void setField(sim, str("fieldSlug"), interpolate(str("value"), sim.variables), nodeId);
    case "httpRequest": {
      const d = node.data as HttpRequestNodeData;
      const name = d.responseVariable?.trim();
      sim.variables.http_status = 200;
      if (name) sim.variables[name] = `[${name}]`;
      return void event(sim, "HTTP request", {
        nodeId,
        simulated: true,
        detail: `${d.method || "GET"} ${interpolateUrl(d.url ?? "", sim.variables)}. Not called; the test pretends it worked${name ? ` and fills in {{${name}}}` : ""}.`,
      });
    }
    case "goToFlow": {
      const d = node.data as GoToFlowNodeData;
      if (!d.flowId) {
        problem(sim, "This Go To Flow step has no target flow.", nodeId);
        return d.returnAfter ? undefined : "stop";
      }
      event(sim, "Goes to another flow", {
        nodeId,
        simulated: true,
        detail: d.returnAfter
          ? "Test that flow on its own; this test continues as if it had finished."
          : "Test that flow on its own; this one ends here.",
      });
      return d.returnAfter ? undefined : "stop";
    }
    case "humanTakeover":
      event(sim, "Handed over to a person", {
        nodeId,
        detail: interpolate(str("message"), sim.variables) || "Automation is paused for this chat.",
      });
      return handOver(sim);
    case "sendToCrm":
      return void event(sim, "Sends the contact to the CRM", {
        nodeId,
        simulated: true,
        detail: interpolate(str("note"), sim.variables) || undefined,
      });
    case "subscribe":
    case "unsubscribe":
      sim.person.isSubscribed = node.type === "subscribe";
      return void event(sim, node.type === "subscribe" ? "Subscribes the contact" : "Unsubscribes the contact", { nodeId });
    case "commentReply": {
      if (!sim.variables.comment_id) {
        return void event(sim, "Comment reply skipped", {
          nodeId,
          detail: "This conversation did not start with a comment.",
        });
      }
      sim.steps.push({
        kind: "message",
        nodeId,
        via: "public_reply",
        options: [],
        text: interpolate(pickLine(str("text")), sim.variables),
      });
      return;
    }
    case "privateReply": {
      const { text, imageUrl } = node.data as PrivateReplyNodeData;
      return send(sim, node, { text, imageUrl }) ? undefined : "stop";
    }
    case "aiResponse":
      return runAi(sim, node);
    case "enrollSequence":
      if (!str("sequenceId")) return void problem(sim, "This step has no sequence.", nodeId);
      return void event(sim, "Enrolls the contact in a sequence", { nodeId, simulated: true });
    default:
      return void problem(sim, `Unknown step type "${node.type}": it does nothing.`, nodeId);
  }
}

function runSendMessage(graph: Graph, sim: Simulation, node: FlowNode): Outcome {
  let messages = ((node.data as SendMessageNodeData).messages ?? [])
    .map((message, m) => ({ message, options: optionsOf(graph, node, message, m) }))
    .filter(({ message }) => hasContent(message));
  if (messages.length === 0) return void problem(sim, "This message is empty, so it is skipped.", node.id);

  // Only one message may answer a comment, so consecutive texts travel together.
  if (sim.comment === "unanswered") {
    const isText = (m: MessageItem) => !!m.text?.trim() && !m.mediaUrl && !m.imageUrl && !m.carousel;
    const end = messages.findIndex(({ message }) => !isText(message));
    const count = end === -1 ? messages.length : end;
    if (count > 1) {
      const texts = messages.slice(0, count);
      messages = [
        {
          message: { text: texts.map(({ message }) => message.text!.trim()).join("\n\n") },
          options: texts.flatMap((t) => t.options),
        },
        ...messages.slice(count),
      ];
    }
  }

  for (const { message, options } of messages) {
    if (!send(sim, node, message, options)) return "stop";
  }
  const branching = graph.edges.some(
    (e) => e.source === node.id && e.sourceHandle?.startsWith(OPTION_PREFIX)
  );
  return branching ? wait(sim, node) : undefined;
}

function optionsOf(graph: Graph, node: FlowNode, message: MessageItem, m: number): SimulatedOption[] {
  // Position-based handles depend on the message's place in the node.
  const padded = [...Array<MessageItem>(m).fill({}), message];
  const urls = [
    ...(message.buttons ?? []),
    ...(message.carousel?.elements ?? []).flatMap((el) => el.buttons ?? []),
  ].map((b) => b.url);
  const quickReplies = message.quickReplies?.length ?? 0;
  return listOptions(padded).map((option, i) => ({
    title: option.title,
    isLink: option.isLink,
    url: urls[i - quickReplies],
    payload: option.isLink
      ? undefined
      : hasEdgeFrom(graph.edges, node.id, option.handle)
        ? encodeOptionPayload(TEST_FLOW_ID, node.id, option.handle)
        : option.payload || undefined,
  }));
}

function runAi(sim: Simulation, node: FlowNode): Outcome {
  const data = node.data as AiResponseNodeData;
  if (sim.person.aiHandsOff && data.handoff !== false) {
    if (data.handoffMessage?.trim()) send(sim, node, { text: data.handoffMessage });
    event(sim, "The AI hands over to a person", { nodeId: node.id, simulated: true });
    return handOver(sim);
  }
  const text = "[The AI writes an answer here]";
  sim.variables.ai_response = text;
  if (data.sendDirectly === false) {
    return void event(sim, "The AI writes an answer", {
      nodeId: node.id,
      simulated: true,
      detail: "Stored in {{ai_response}}, not sent by this step.",
    });
  }
  return send(sim, node, { text }, [], true) ? undefined : "stop";
}

function handOver(sim: Simulation): "stop" {
  settle(sim);
  sim.status = "handed_off";
  return "stop";
}

// ── Effects ──────────────────────────────────────────────────────────────────

/** Shows a message, or why the live flow would not be allowed to send it. */
function send(
  sim: Simulation,
  node: FlowNode,
  raw: MessageItem,
  options: SimulatedOption[] = [],
  simulated = false
): boolean {
  const message = interpolateDeep(raw, sim.variables);
  const refused = refusal(sim, message);
  if (refused) {
    problem(sim, refused, node.id);
    return false;
  }
  const url = (message.mediaUrl || message.imageUrl)?.trim();
  const isPrivateReply = sim.comment === "unanswered";
  sim.steps.push({
    kind: "message",
    nodeId: node.id,
    via: isPrivateReply ? "private_reply" : "dm",
    text: message.text?.trim() || undefined,
    // A private reply to a comment carries text only.
    media: url && !isPrivateReply ? { type: message.mediaType || "image", url } : undefined,
    cards: message.carousel?.elements,
    options: options.map((o) => ({
      ...o,
      title: interpolate(o.title, sim.variables),
      url: o.url && interpolate(o.url, sim.variables),
    })),
    ...(simulated ? { simulated } : {}),
  });
  if (isPrivateReply) sim.comment = "used";
  return true;
}

function refusal(sim: Simulation, message: MessageItem): string | null {
  if (sim.unprompted && !sim.person.isSubscribed) {
    return "Not sent: this person opted out. The flow ends here.";
  }
  if (sim.comment === "used") {
    return "Not sent: a comment allows one private reply. Offer a button or ask a question first; the flow can go on once the person answers.";
  }
  if (!sim.comment && WINDOWED.includes(sim.person.platform) && sim.silentMs >= WINDOW_MS) {
    return "Not sent: Meta only allows messages within 24 hours of the person's last message. The flow ends here.";
  }
  if (sim.comment === "unanswered" && !message.text?.trim() && !message.carousel) {
    return "Not sent: a comment can only be answered with text first.";
  }
  return hasContent(message) ? null : "Not sent: the message is empty.";
}

function setField(sim: Simulation, field: string, value: string, nodeId: string) {
  const slug = slugify(field);
  if (!slug) return problem(sim, "This step has no field name.", nodeId);
  sim.person.customFields[slug] = value;
  sim.variables[slug] = value;
  event(sim, `Saves ${slug}`, { nodeId, detail: value || "(empty)" });
}

function event(
  sim: Simulation,
  label: string,
  extra: { nodeId?: string; detail?: string; simulated?: boolean } = {}
) {
  sim.steps.push({ kind: "event", label, ...extra });
}

function problem(sim: Simulation, text: string, nodeId?: string) {
  sim.steps.push({ kind: "problem", text, nodeId });
}

/** One of several reply texts, one per line (pickVariant in outbound.ts is server-only). */
function pickLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[Math.floor(Math.random() * lines.length)] ?? "";
}
