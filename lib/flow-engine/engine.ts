import { queueLead, reportPreference } from "@/lib/crm";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import type {
  AiResponseNodeData,
  ABSplitNodeData,
  AskQuestionNodeData,
  CommentReplyNodeData,
  ConditionNodeData,
  DelayNodeData,
  EnrollSequenceNodeData,
  FlowEdge,
  FlowExecutionContext,
  FlowNode,
  FlowRunResult,
  GoToFlowNodeData,
  HttpRequestNodeData,
  HumanTakeoverNodeData,
  SendToCrmNodeData,
  MessageItem,
  PrivateReplyNodeData,
  SendMessageNodeData,
  SetFieldNodeData,
  SmartDelayNodeData,
  TagNodeData,
} from "./types";
import { generateAiResponse } from "./nodes/ai-response";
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
  optionHandle,
  parseAnswer,
  pickSplitPath,
  slugify,
} from "./graph";
import {
  firstNameOf,
  interpolate,
  interpolateDeep,
  interpolateJson,
  interpolateUrl,
  type Variables,
} from "./variables";
import { pickVariant, replyToComment, sendMessage, type SendResult } from "@/lib/outbound";
import { isWithinBusinessHours, type BusinessHours } from "@/lib/automation-state";
import { requestHuman, stopActiveSessions } from "@/lib/conversation-control";
import { enrollInSequence } from "@/lib/sequence-enrollment";
import { createZernioClient } from "@/lib/zernio-client";
import { safeFetch } from "@/lib/safe-fetch";

type Client = SupabaseClient<Database>;
type Session = Database["public"]["Tables"]["flow_sessions"]["Row"];

const MAX_STEPS = 50;
/** Delays up to this long are waited out here, so they also work without a cron. */
const INLINE_DELAY_MS = 10_000;
/** After this long an unanswered question no longer claims the contact's next message. */
const WAITING_MAX_AGE_MS = 7 * 86_400_000;

// Thrown before resumeSession advances current_node_id, so callers may retry
// without cancelling the session.
export class FlowLoadError extends Error {}

interface Graph {
  flowId: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

interface StackFrame {
  flowId: string;
  /** Go To Flow node to continue after. */
  nodeId: string;
}

interface Run {
  supabase: Client;
  sessionId: string;
  graph: Graph;
  stack: StackFrame[];
  context: FlowExecutionContext;
  variables: Variables;
  /** True when a timer continued the flow rather than a message from the contact. */
  unprompted: boolean;
  result: FlowRunResult;
}

type NodeOutcome =
  | void
  /** Follow the edge leaving one of these handles. */
  | { handles: string[] }
  /** Stop here; the session is parked, or settled by the node itself. */
  | "stop"
  /** Stop and close the session as cancelled. */
  | "cancel"
  /** Continue in the graph the node switched to. */
  | { enter: FlowNode | undefined };

// ── Loading ──────────────────────────────────────────────────────────────────

/**
 * Loads what was last published. The canvas saves drafts into the same flows
 * row, so running flows.nodes would put half-finished edits in front of customers.
 */
async function loadPublishedGraph(
  supabase: Client,
  flowId: string,
  workspaceId: string
): Promise<Graph | null> {
  const { data: flow, error } = await supabase
    .from("flows")
    .select("id, nodes, edges, version, status")
    .eq("id", flowId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw new FlowLoadError(`flow ${flowId} could not be loaded: ${error.message}`);
  if (!flow || flow.status !== "published") return null;

  const { data: version, error: versionError } = await supabase
    .from("flow_versions")
    .select("nodes, edges")
    .eq("flow_id", flowId)
    .eq("version", flow.version)
    .maybeSingle();
  if (versionError) {
    throw new FlowLoadError(`flow ${flowId} could not be loaded: ${versionError.message}`);
  }
  const source = version ?? flow; // Published before versions existed
  return {
    flowId,
    nodes: normalizeNodes(source.nodes),
    edges: (Array.isArray(source.edges) ? source.edges : []) as unknown as FlowEdge[],
  };
}

async function loadContact(supabase: Client, contactId: string) {
  const { data } = await supabase
    .from("contacts")
    .select(
      "display_name, email, is_subscribed, contact_tags(tags(name)), contact_custom_fields(value, custom_field_definitions(slug))"
    )
    .eq("id", contactId)
    .maybeSingle();
  const contact = data as unknown as {
    display_name: string | null;
    email: string | null;
    is_subscribed: boolean;
    contact_tags: Array<{ tags: { name: string } | null }> | null;
    contact_custom_fields: Array<{
      value: string | null;
      custom_field_definitions: { slug: string } | null;
    }> | null;
  } | null;
  const customFields: Record<string, string> = {};
  for (const field of contact?.contact_custom_fields ?? []) {
    if (field.custom_field_definitions) {
      customFields[field.custom_field_definitions.slug] = field.value ?? "";
    }
  }
  return {
    name: contact?.display_name ?? "",
    email: contact?.email ?? "",
    isSubscribed: contact?.is_subscribed ?? false,
    tags: (contact?.contact_tags ?? []).flatMap((t) => (t.tags ? [t.tags.name] : [])),
    customFields,
  };
}

/** Variables every flow can use: contact details and custom fields. */
async function contactVariables(
  supabase: Client,
  context: FlowExecutionContext
): Promise<Variables> {
  const [contact, { data: identity }] = await Promise.all([
    loadContact(supabase, context.contactId),
    supabase
      .from("contact_channels")
      .select("platform_username")
      .eq("contact_id", context.contactId)
      .eq("channel_id", context.channelId)
      .limit(1)
      .maybeSingle(),
  ]);
  return {
    ...contact.customFields,
    name: contact.name,
    first_name: firstNameOf(contact.name) ?? "",
    username: identity?.platform_username ?? "",
    ...(contact.email ? { email: contact.email } : {}),
  };
}

// ── Starting ─────────────────────────────────────────────────────────────────

const newResult = (): FlowRunResult => ({ handled: true, sent: 0, failed: 0 });
const notHandled = (error?: string): FlowRunResult => ({
  handled: false,
  sent: 0,
  failed: 0,
  ...(error ? { error } : {}),
});

/** Starts a published flow for a contact. */
export async function executeFlow(
  supabase: Client,
  context: FlowExecutionContext,
  options: {
    triggerType?: string;
    /** Start behind this button instead of at the trigger. */
    from?: { nodeId: string; handle: string };
  } = {}
): Promise<FlowRunResult> {
  const graph = await loadPublishedGraph(supabase, context.flowId, context.workspaceId);
  if (!graph) return notHandled("The flow is not published");

  let start: FlowNode | undefined;
  if (options.from) {
    const { nodeId, handle } = options.from;
    if (!hasEdgeFrom(graph.edges, nodeId, handle)) return notHandled("The button leads nowhere");
    start = targetOf(graph, findNextEdge(graph.edges, nodeId, [handle]));
  } else {
    start = entryNode(graph, context.entryNodeId, options.triggerType);
  }
  if (!start) return notHandled("The flow has no first step");

  // One conversation, one line of questions: a flow waiting for an answer, or
  // an earlier run of this same flow, ends when a new one starts.
  await supabase
    .from("flow_sessions")
    .update({ status: "cancelled", waiting_for_input: false })
    .eq("contact_id", context.contactId)
    .eq("channel_id", context.channelId)
    .eq("status", "active")
    .or(`waiting_for_input.eq.true,flow_id.eq.${context.flowId}`);

  const variables: Variables = {
    ...(await contactVariables(supabase, context)),
    ...(context.variables ?? {}),
  };
  if (context.incomingMessage.text) variables.message ??= context.incomingMessage.text;

  const { data: session, error } = await supabase
    .from("flow_sessions")
    .insert({
      contact_id: context.contactId,
      flow_id: context.flowId,
      channel_id: context.channelId,
      status: "active",
      variables: variables as Json,
    })
    .select("id")
    .single();
  if (error || !session) throw new Error(`flow session could not be created: ${error?.message}`);

  await supabase.from("analytics_events").insert({
    workspace_id: context.workspaceId,
    flow_id: context.flowId,
    contact_id: context.contactId,
    event_type: "flow_started",
    metadata: {
      triggerId: context.triggerId,
      triggerType: options.triggerType ?? null,
      channelId: context.channelId,
    },
  });

  const run: Run = {
    supabase,
    sessionId: session.id,
    graph,
    stack: [],
    context: { ...context, variables },
    variables,
    unprompted: false,
    result: newResult(),
  };
  try {
    await traverse(run, start);
  } catch (err) {
    await closeSession(supabase, session.id, "cancelled");
    throw err;
  }
  return run.result;
}

/** First step behind the trigger that fired; flows can have several triggers. */
function entryNode(graph: Graph, nodeId?: string, triggerType?: string): FlowNode | undefined {
  const triggers = graph.nodes.filter((n) => n.type === "trigger");
  const typeOf = (n: FlowNode) =>
    (n.data as unknown as { triggerType?: string }).triggerType ?? "keyword";
  const trigger =
    triggers.find((n) => n.id === nodeId) ??
    triggers.find((n) => typeOf(n) === triggerType) ??
    triggers[0];
  return trigger && targetOf(graph, findNextEdge(graph.edges, trigger.id));
}

const targetOf = (graph: Graph, edge: FlowEdge | undefined) =>
  edge && graph.nodes.find((n) => n.id === edge.target);

// ── Continuing with a reply ──────────────────────────────────────────────────

/**
 * Gives a message to the flow that is waiting for one. Returns null when no
 * flow waits, or the message is not an answer to it (for example free text
 * while buttons were offered); triggers may then take the message.
 */
export async function continueWithReply(
  supabase: Client,
  context: Omit<FlowExecutionContext, "flowId" | "triggerId">
): Promise<FlowRunResult | null> {
  const { data: sessions, error } = await supabase
    .from("flow_sessions")
    .select("*")
    .eq("contact_id", context.contactId)
    .eq("channel_id", context.channelId)
    .eq("status", "active")
    .eq("waiting_for_input", true)
    .gte("updated_at", new Date(Date.now() - WAITING_MAX_AGE_MS).toISOString())
    .order("updated_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`waiting flow could not be loaded: ${error.message}`);
  const session = sessions?.[0];
  if (!session) return null;

  return resumeSession(supabase, session, {
    ...context,
    triggerId: "",
    flowId: session.flow_id,
  });
}

/** Runs the branch behind a button sent earlier, even long after that flow ended. */
export async function startFromButton(
  supabase: Client,
  context: Omit<FlowExecutionContext, "flowId" | "triggerId">
): Promise<FlowRunResult | null> {
  const { postbackPayload, quickReplyPayload, callbackData } = context.incomingMessage;
  const option = decodeOptionPayload(postbackPayload ?? quickReplyPayload ?? callbackData);
  if (!option) return null;
  const result = await executeFlow(
    supabase,
    { ...context, triggerId: "", flowId: option.flowId },
    { triggerType: "button", from: option }
  );
  return result.handled ? result : null;
}

/**
 * Continues a parked session: with the contact's reply, or, when the message
 * is empty, because its timer ran out.
 */
export async function resumeSession(
  supabase: Client,
  session: Session,
  context: FlowExecutionContext
): Promise<FlowRunResult | null> {
  const graph = await loadPublishedGraph(supabase, session.flow_id, context.workspaceId);
  const node = graph?.nodes.find((n) => n.id === session.current_node_id);
  if (!graph || !node) {
    await cancelUnresumableSession(
      supabase,
      session.id,
      graph
        ? `node ${session.current_node_id} no longer exists in flow ${session.flow_id}`
        : `flow ${session.flow_id} is no longer published`
    );
    return null;
  }

  const reply = context.incomingMessage;
  const isTimer = !Object.values(reply).some((v) => v !== undefined && v !== null && v !== false);
  const variables = (session.variables ?? {}) as Variables;
  const step = isTimer
    ? afterTimeout(graph, node)
    : afterReply(graph, node, reply, variables, session.flow_id);
  if (step === "not_mine") return null;

  // Two messages in quick succession must not both continue the flow.
  const { data: claimed, error: claimError } = await supabase
    .from("flow_sessions")
    .update({ waiting_for_input: false, waiting_until: null })
    .eq("id", session.id)
    .eq("status", "active")
    .eq("waiting_for_input", session.waiting_for_input)
    .select("id");
  if (claimError) throw new FlowLoadError(`session could not be claimed: ${claimError.message}`);
  if (!claimed?.length) return newResult();

  const merged: Variables = {
    ...(await contactVariables(supabase, context)),
    ...variables,
    ...(reply.text ? { message: reply.text } : {}),
  };
  const run: Run = {
    supabase,
    sessionId: session.id,
    graph,
    stack: (Array.isArray(session.flow_stack) ? session.flow_stack : []) as unknown as StackFrame[],
    context: { ...context, flowId: session.flow_id, variables: merged },
    variables: merged,
    unprompted: isTimer,
    result: newResult(),
  };

  try {
    if (step.retry !== undefined) {
      await askAgain(run, node, step.retry);
      return run.result;
    }
    if (step.answer !== undefined) await saveAnswer(run, node, step.answer);
    const next = step.end
      ? undefined
      : targetOf(graph, findNextEdge(graph.edges, node.id, step.handles));
    await traverse(run, next);
    return run.result;
  } catch (err) {
    // Part of the flow already ran; continuing later could repeat messages.
    await closeSession(supabase, session.id, "cancelled");
    throw new Error(`flow stopped midway: ${err instanceof Error ? err.message : err}`);
  }
}

type ReplyStep =
  | "not_mine"
  | { retry: number }
  | { retry?: undefined; handles?: string[]; answer?: string; end?: boolean };

function afterTimeout(graph: Graph, node: FlowNode): Exclude<ReplyStep, "not_mine" | { retry: number }> {
  if (hasEdgeFrom(graph.edges, node.id, "no_reply")) return { handles: ["no_reply"] };
  // Without a separate "no reply" branch, a wait simply moves on; an
  // unanswered question must not pretend it was answered.
  return node.type === "askQuestion" || node.type === "sendMessage" ? { end: true } : {};
}

function afterReply(
  graph: Graph,
  node: FlowNode,
  reply: FlowExecutionContext["incomingMessage"],
  variables: Variables,
  flowId: string
): ReplyStep {
  const payload = reply.postbackPayload ?? reply.quickReplyPayload ?? reply.callbackData;
  const target = decodeOptionPayload(payload);
  // A tap on a button from some earlier message is not an answer to this step.
  if (target && (target.nodeId !== node.id || target.flowId !== flowId)) return "not_mine";

  if (node.type === "sendMessage") {
    const options = listOptions((node.data as SendMessageNodeData).messages);
    const chosen = matchOption(options, { text: reply.text, payload });
    if (chosen && hasEdgeFrom(graph.edges, node.id, chosen.handle)) {
      return { handles: [chosen.handle] };
    }
    // The plain connection means "any other reply"
    return (chosen || reply.text) && findNextEdge(graph.edges, node.id) ? {} : "not_mine";
  }

  if (node.type === "askQuestion") {
    const data = node.data as unknown as AskQuestionNodeData;
    const answer = parseAnswer(reply.text, data.answerType);
    if (answer !== null) return { answer };
    const retries = Number(variables[retryKey(node)] ?? 0);
    if (retries < (data.maxRetries ?? 2)) return { retry: retries + 1 };
    return afterTimeout(graph, node);
  }
  return {};
}

const retryKey = (node: FlowNode) => `retries_${node.id}`;

async function askAgain(run: Run, node: FlowNode, attempt: number) {
  const data = node.data as unknown as AskQuestionNodeData;
  run.variables[retryKey(node)] = attempt;
  await saveVariables(run);
  const text = data.retryMessage?.trim() || data.question;
  const outcome = await send(run, node, { text });
  if (outcome.status === "sent") await waitForReply(run, node, data);
  else await closeSession(run.supabase, run.sessionId, "cancelled");
}

async function saveAnswer(run: Run, node: FlowNode, answer: string) {
  const data = node.data as unknown as AskQuestionNodeData;
  run.variables.answer = answer;
  delete run.variables[retryKey(node)];
  if (data.saveTo?.trim()) await setCustomField(run, data.saveTo, answer);
  if (data.answerType === "email") {
    await run.supabase.from("contacts").update({ email: answer }).eq("id", run.context.contactId);
    run.variables.email = answer;
  }
  await saveVariables(run);
}

// ── Traversal ────────────────────────────────────────────────────────────────

async function traverse(run: Run, start: FlowNode | undefined) {
  let node = start;
  for (let steps = 0; ; steps++) {
    if (!node) {
      node = await returnFromSubflow(run);
      if (!node) {
        await completeSession(run);
        return;
      }
    }
    if (steps >= MAX_STEPS) {
      console.error(`Flow ${run.context.flowId} ran ${MAX_STEPS} steps without a pause; stopping`);
      await closeSession(run.supabase, run.sessionId, "cancelled");
      return;
    }

    // Also the stop signal: a teammate who takes over cancels the session.
    const { data: advanced, error } = await run.supabase
      .from("flow_sessions")
      .update({ current_node_id: node.id })
      .eq("id", run.sessionId)
      .eq("status", "active")
      .select("id");
    if (error) throw new Error(`session could not be advanced: ${error.message}`);
    if (!advanced?.length) return;

    await run.supabase.from("analytics_events").insert({
      workspace_id: run.context.workspaceId,
      flow_id: run.graph.flowId,
      contact_id: run.context.contactId,
      event_type: "node_executed",
      metadata: { nodeId: node.id, nodeType: node.type },
    });

    const outcome = await executeNode(run, node);
    if (outcome === "stop") return;
    if (outcome === "cancel") {
      await closeSession(run.supabase, run.sessionId, "cancelled");
      return;
    }
    node =
      outcome && "enter" in outcome
        ? outcome.enter
        : targetOf(run.graph, findNextEdge(run.graph.edges, node.id, outcome?.handles));
  }
}

async function returnFromSubflow(run: Run): Promise<FlowNode | undefined> {
  while (run.stack.length > 0) {
    const frame = run.stack.pop()!;
    const graph = await loadPublishedGraph(run.supabase, frame.flowId, run.context.workspaceId);
    if (!graph) continue;
    await switchFlow(run, graph);
    const next = targetOf(graph, findNextEdge(graph.edges, frame.nodeId));
    if (next) return next;
  }
  return undefined;
}

async function switchFlow(run: Run, graph: Graph) {
  run.graph = graph;
  run.context.flowId = graph.flowId;
  const { error } = await run.supabase
    .from("flow_sessions")
    .update({ flow_id: graph.flowId, flow_stack: run.stack as unknown as Json })
    .eq("id", run.sessionId);
  if (error) throw new Error(`session could not switch flows: ${error.message}`);
}

async function executeNode(run: Run, node: FlowNode): Promise<NodeOutcome> {
  switch (node.type) {
    case "sendMessage":
      return executeSendMessage(run, node);
    case "askQuestion": {
      const data = node.data as unknown as AskQuestionNodeData;
      delete run.variables[retryKey(node)];
      const sent = await send(run, node, { text: data.question });
      if (sent.status !== "sent") return "cancel";
      return waitForReply(run, node, data);
    }
    case "smartDelay":
      return waitForReply(run, node, node.data as SmartDelayNodeData);
    case "delay":
      return executeDelay(run, node);
    case "condition":
      return executeCondition(run, node.data as unknown as ConditionNodeData);
    case "abSplit":
      return { handles: pickSplitPath((node.data as ABSplitNodeData).paths).handles };
    case "addTag":
    case "removeTag":
      return executeTag(run, node);
    case "setCustomField": {
      const data = node.data as SetFieldNodeData;
      return setCustomField(run, data.fieldSlug, interpolate(data.value ?? "", run.variables));
    }
    case "httpRequest":
      return executeHttpRequest(run, node.data as HttpRequestNodeData);
    case "goToFlow":
      return executeGoToFlow(run, node);
    case "humanTakeover": {
      const note = (node.data as HumanTakeoverNodeData).message;
      await requestHuman(run.supabase, run.context.conversationId, {
        note: note && interpolate(note, run.variables),
        pause: true,
      });
      await handOver(run);
      return "stop";
    }
    case "subscribe":
    case "unsubscribe": {
      const subscribed = node.type === "subscribe";
      await run.supabase
        .from("contacts")
        .update({ is_subscribed: subscribed })
        .eq("id", run.context.contactId);
      await reportPreference(run.supabase, {
        workspaceId: run.context.workspaceId,
        contactId: run.context.contactId,
        optedOut: !subscribed,
      });
      return;
    }
    case "sendToCrm": {
      // The customer's chat goes on whatever happens here.
      try {
        const { data: flow } = await run.supabase
          .from("flows")
          .select("name")
          .eq("id", run.graph.flowId)
          .maybeSingle();
        const outcome = await queueLead(run.supabase, {
          workspaceId: run.context.workspaceId,
          conversationId: run.context.conversationId,
          source: { kind: "FLOW", teammateEmail: null, flowName: flow?.name ?? null },
          note: interpolate((node.data as SendToCrmNodeData).note ?? "", run.variables),
        });
        if (!outcome.queued) console.warn(`Not sent to the CRM: ${outcome.reason}`);
      } catch (err) {
        console.error("Not sent to the CRM:", err);
      }
      return;
    }
    case "commentReply": {
      const comment = commentOf(run);
      if (!comment) return;
      await replyToComment(run.supabase, {
        workspaceId: run.context.workspaceId,
        channelId: run.context.channelId,
        ...comment,
        text: interpolate(pickVariant((node.data as CommentReplyNodeData).text ?? ""), run.variables),
      });
      return;
    }
    case "privateReply": {
      const data = node.data as PrivateReplyNodeData;
      const sent = await send(run, node, { text: data.text, imageUrl: data.imageUrl });
      return sent.status === "refused" ? "cancel" : undefined;
    }
    case "aiResponse":
      return executeAiNode(run, node);
    case "enrollSequence": {
      const outcome = await enrollInSequence(run.supabase, {
        workspaceId: run.context.workspaceId,
        sequenceId: (node.data as EnrollSequenceNodeData).sequenceId,
        contactId: run.context.contactId,
        channelId: run.context.channelId,
      });
      if (!outcome.enrolled) console.warn(`Not enrolled in sequence: ${outcome.reason}`);
      return;
    }
    default:
      return;
  }
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** The comment this run answers, if it started from one. */
function commentOf(run: Run) {
  const { comment_id, post_id } = run.variables;
  return comment_id && post_id
    ? { commentId: String(comment_id), postId: String(post_id) }
    : undefined;
}

const PRIVATE_REPLY_USED = "private_reply_used";

async function send(
  run: Run,
  node: FlowNode,
  message: MessageItem,
  /** raw: AI text goes out as written, so {{...}} inside it is not expanded. */
  { raw = false } = {}
): Promise<SendResult> {
  // Instagram allows exactly one private reply per comment; it opens the chat.
  const comment = run.variables[PRIVATE_REPLY_USED] ? undefined : commentOf(run);
  const outcome = await sendMessage(run.supabase, {
    conversationId: run.context.conversationId,
    content: raw ? message : interpolateDeep(message, run.variables),
    kind: run.unprompted ? "unprompted" : "reply",
    flowId: run.graph.flowId,
    nodeId: node.id,
    comment,
  });
  if (outcome.status === "sent") {
    run.result.sent++;
    if (comment) {
      run.variables[PRIVATE_REPLY_USED] = true;
      await saveVariables(run);
    }
  } else {
    run.result.error = outcome.error;
    if (outcome.status === "failed") run.result.failed++;
  }
  return outcome;
}

async function executeSendMessage(run: Run, node: FlowNode): Promise<NodeOutcome> {
  const branching = run.graph.edges.some(
    (e) => e.source === node.id && e.sourceHandle?.startsWith(OPTION_PREFIX)
  );
  let messages = ((node.data as SendMessageNodeData).messages ?? [])
    .map((m, i) => withBranchPayloads(run, node, m, i))
    .filter(hasContent);
  if (commentOf(run) && !run.variables[PRIVATE_REPLY_USED]) messages = mergeForPrivateReply(messages);
  if (messages.length === 0) return;

  let sentAny = false;
  for (const [i, message] of messages.entries()) {
    if (i > 0) await sleep(500);
    const outcome = await send(run, node, message);
    if (outcome.status === "refused") return "cancel";
    if (outcome.status === "sent") sentAny = true;
  }
  // Nobody can answer buttons that never arrived.
  if (branching) return sentAny ? waitForReply(run, node) : "cancel";
}

/** Buttons with their own branch carry an address back to it. */
function withBranchPayloads(run: Run, node: FlowNode, message: MessageItem, m: number): MessageItem {
  const payloadFor = (option: { id?: string; payload?: string }, at: string) => {
    const handle = optionHandle(option, at);
    return hasEdgeFrom(run.graph.edges, node.id, handle)
      ? encodeOptionPayload(run.graph.flowId, node.id, handle)
      : option.payload;
  };
  return {
    ...message,
    quickReplies: message.quickReplies?.map((q, i) => ({
      ...q,
      payload: payloadFor(q, `q${m}.${i}`) ?? "",
    })),
    buttons: message.buttons?.map((b, i) => ({ ...b, payload: payloadFor(b, `b${m}.${i}`) })),
    carousel: message.carousel && {
      elements: message.carousel.elements.map((el, c) => ({
        ...el,
        buttons: el.buttons?.map((b, i) => ({ ...b, payload: payloadFor(b, `c${m}.${c}.${i}`) })),
      })),
    },
  };
}

/** Only one message may answer a comment, so consecutive texts travel together. */
function mergeForPrivateReply(messages: MessageItem[]): MessageItem[] {
  const isText = (m: MessageItem) => !!m.text?.trim() && !m.mediaUrl && !m.imageUrl && !m.carousel;
  const count = messages.findIndex((m) => !isText(m));
  const texts = count === -1 ? messages : messages.slice(0, count);
  if (texts.length < 2) return messages;
  const merged: MessageItem = {
    text: texts.map((m) => m.text!.trim()).join("\n\n"),
    buttons: texts.flatMap((m) => m.buttons ?? []),
    quickReplies: texts.flatMap((m) => m.quickReplies ?? []),
  };
  return [merged, ...messages.slice(texts.length)];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Waiting ──────────────────────────────────────────────────────────────────

async function waitForReply(
  run: Run,
  node: FlowNode,
  data?: { timeout?: number; timeoutUnit?: string }
): Promise<"stop"> {
  const ms = Number(data?.timeout) > 0 ? durationMs(data?.timeout, data?.timeoutUnit ?? "hours", 0) : 0;
  const until = ms > 0 ? new Date(Date.now() + ms).toISOString() : null;
  if (until) await scheduleResume(run, node, until);
  await park(run, { waiting_for_input: true, waiting_until: until });
  return "stop";
}

async function executeDelay(run: Run, node: FlowNode): Promise<NodeOutcome> {
  const data = node.data as DelayNodeData;
  const fixed = data.waitUntilUtc ?? data.waitUntil;
  const ms = fixed
    ? new Date(fixed).getTime() - Date.now()
    : durationMs(data.duration ?? 0, data.unit, 0);
  if (!Number.isFinite(ms) || ms <= 0) return;
  if (ms <= INLINE_DELAY_MS) {
    await sleep(ms);
    return;
  }
  const until = new Date(Date.now() + ms).toISOString();
  await scheduleResume(run, node, until);
  await park(run, { waiting_for_input: false, waiting_until: until });
  return "stop";
}

async function scheduleResume(run: Run, node: FlowNode, runAt: string) {
  const { context } = run;
  const { error } = await run.supabase.from("scheduled_jobs").insert({
    type: "resume_flow",
    payload: {
      sessionId: run.sessionId,
      nodeId: node.id,
      /** Lets a timer recognise that the session has since been re-parked. */
      waitingUntil: runAt,
      flowId: run.graph.flowId,
      channelId: context.channelId,
      contactId: context.contactId,
      conversationId: context.conversationId,
      workspaceId: context.workspaceId,
    },
    run_at: runAt,
  });
  if (error) throw new Error(`timer could not be scheduled: ${error.message}`);
}

async function park(
  run: Run,
  state: { waiting_for_input: boolean; waiting_until: string | null }
) {
  const { error } = await run.supabase
    .from("flow_sessions")
    .update({ ...state, variables: run.variables as Json })
    .eq("id", run.sessionId)
    .eq("status", "active");
  if (error) throw new Error(`session could not be parked: ${error.message}`);
}

async function saveVariables(run: Run) {
  await run.supabase
    .from("flow_sessions")
    .update({ variables: run.variables as Json })
    .eq("id", run.sessionId);
}

// ── Logic and actions ────────────────────────────────────────────────────────

async function executeCondition(run: Run, data: ConditionNodeData): Promise<NodeOutcome> {
  const { supabase, context } = run;
  const uses = (field: string) => data.conditions?.some((c) => c.field === field);
  const [contact, { data: channel }, { data: workspace }] = await Promise.all([
    loadContact(supabase, context.contactId),
    supabase
      .from("channels")
      .select("platform, late_account_id")
      .eq("id", context.channelId)
      .single(),
    supabase
      .from("workspaces")
      .select("business_hours, late_api_key_encrypted")
      .eq("id", context.workspaceId)
      .single(),
  ]);

  let isFollower = context.isFollower;
  if (isFollower === undefined && uses("is_follower") && workspace?.late_api_key_encrypted && channel) {
    isFollower = await lookUpFollower(run, workspace.late_api_key_encrypted, channel.late_account_id);
  }

  const passed = evaluateConditions(data.conditions, data.logic, {
    platform: channel?.platform,
    isSubscribed: contact.isSubscribed,
    tags: contact.tags,
    customFields: contact.customFields,
    variables: run.variables,
    withinBusinessHours: isWithinBusinessHours(
      workspace?.business_hours as unknown as BusinessHours | null
    ),
    isFollower,
  });
  return { handles: conditionHandles(passed) };
}

async function lookUpFollower(run: Run, apiKey: string, accountId: string) {
  const { data: identity } = await run.supabase
    .from("contact_channels")
    .select("platform_sender_id")
    .eq("contact_id", run.context.contactId)
    .eq("channel_id", run.context.channelId)
    .limit(1)
    .maybeSingle();
  if (!identity) return undefined;
  try {
    const res = await createZernioClient(apiKey).accounts.getInstagramFollowStatus({
      path: { accountId, userId: identity.platform_sender_id },
      query: { refresh: true },
    });
    return res.data?.isFollower ?? undefined;
  } catch (err) {
    console.error("Follow status lookup failed:", err);
    return undefined;
  }
}

async function executeTag(run: Run, node: FlowNode) {
  const { supabase, context } = run;
  const name = interpolate((node.data as TagNodeData).tagName ?? "", run.variables).trim();
  if (!name) return;

  if (node.type === "removeTag") {
    const { data: tag } = await supabase
      .from("tags")
      .select("id")
      .eq("workspace_id", context.workspaceId)
      .eq("name", name)
      .maybeSingle();
    if (tag) {
      await supabase
        .from("contact_tags")
        .delete()
        .eq("contact_id", context.contactId)
        .eq("tag_id", tag.id);
    }
    return;
  }

  const { data: tag } = await supabase
    .from("tags")
    .upsert({ workspace_id: context.workspaceId, name }, { onConflict: "workspace_id,name" })
    .select("id")
    .single();
  if (tag) {
    await supabase.from("contact_tags").upsert({ contact_id: context.contactId, tag_id: tag.id });
  }
}

async function setCustomField(run: Run, field: string, value: string) {
  const slug = slugify(field ?? "");
  if (!slug) return;
  const { supabase, context } = run;
  // Fields used in a flow are created on first use; nothing else creates them.
  await supabase
    .from("custom_field_definitions")
    .upsert(
      { workspace_id: context.workspaceId, name: field.trim(), slug, type: "text" },
      { onConflict: "workspace_id,slug", ignoreDuplicates: true }
    );
  const { data: definition } = await supabase
    .from("custom_field_definitions")
    .select("id")
    .eq("workspace_id", context.workspaceId)
    .eq("slug", slug)
    .single();
  if (!definition) return;
  await supabase
    .from("contact_custom_fields")
    .upsert(
      { contact_id: context.contactId, field_id: definition.id, value },
      { onConflict: "contact_id,field_id" }
    );
  run.variables[slug] = value;
  await saveVariables(run);
}

async function executeHttpRequest(run: Run, data: HttpRequestNodeData) {
  const method = data.method || "GET";
  const name = data.responseVariable?.trim();
  try {
    const body = data.body?.trim();
    const isJson = !!body && /^[[{]/.test(body);
    const response = await safeFetch(interpolateUrl(data.url ?? "", run.variables), {
      method,
      headers: {
        "Content-Type": "application/json",
        ...interpolateDeep(data.headers ?? {}, run.variables),
      },
      body:
        method === "GET" || !body
          ? undefined
          : (isJson ? interpolateJson : interpolate)(body, run.variables),
    });
    run.variables.http_status = response.status;
    if (name) {
      try {
        run.variables[name] = JSON.parse(response.body);
      } catch {
        run.variables[name] = response.body;
      }
    }
  } catch (err) {
    console.error("HTTP request failed:", err instanceof Error ? err.message : err);
    run.variables.http_status = 0;
    if (name) run.variables[name] = "";
  }
  await saveVariables(run);
}

async function executeGoToFlow(run: Run, node: FlowNode): Promise<NodeOutcome> {
  const data = node.data as GoToFlowNodeData;
  const target = data.flowId
    ? await loadPublishedGraph(run.supabase, data.flowId, run.context.workspaceId)
    : null;
  if (!target) {
    console.warn(`Go To Flow: flow ${data.flowId} is not published`);
    return data.returnAfter ? undefined : "cancel";
  }
  if (data.returnAfter) run.stack.push({ flowId: run.graph.flowId, nodeId: node.id });
  await switchFlow(run, target);
  return { enter: entryNode(target) };
}

async function executeAiNode(run: Run, node: FlowNode): Promise<NodeOutcome> {
  const data = node.data as AiResponseNodeData;
  const outcome = await generateAiResponse(run.supabase, data, run.context);

  if (outcome.type === "text") {
    run.variables.ai_response = outcome.text;
    await saveVariables(run);
    if (data.sendDirectly === false) return;
    const sent = await send(run, node, { text: outcome.text }, { raw: true });
    return sent.status === "sent" ? undefined : "cancel";
  }

  // Never leave the customer with an invented or broken answer.
  const isHandoff = outcome.type === "handoff";
  if (isHandoff && data.handoffMessage?.trim()) {
    await send(run, node, { text: data.handoffMessage });
  }
  await requestHuman(run.supabase, run.context.conversationId, {
    note: isHandoff
      ? "The AI passed this conversation to a person."
      : "The AI could not answer. Check the AI key and model in Settings.",
    pause: isHandoff,
  });
  if (!isHandoff) {
    run.result.failed++;
    run.result.error = outcome.error;
    return "cancel";
  }
  await handOver(run);
  return "stop";
}

/** Ends this run and any other for the contact, now that a person is needed. */
async function handOver(run: Run) {
  await run.supabase
    .from("flow_sessions")
    .update({ status: "completed", human_takeover_at: new Date().toISOString() })
    .eq("id", run.sessionId);
  await stopActiveSessions(run.supabase, {
    contactId: run.context.contactId,
    channelId: run.context.channelId,
  });
}

// ── Settling ─────────────────────────────────────────────────────────────────

/** Only an active session can be closed: a concurrent cancel must win. */
async function closeSession(
  supabase: Client,
  sessionId: string,
  status: "completed" | "cancelled"
): Promise<boolean> {
  const { data, error } = await supabase
    .from("flow_sessions")
    .update({ status, waiting_for_input: false, waiting_until: null })
    .eq("id", sessionId)
    .eq("status", "active")
    .select("id");
  if (error) console.error(`Session ${sessionId} could not be closed: ${error.message}`);
  return !!data?.length;
}

async function completeSession(run: Run) {
  if (!(await closeSession(run.supabase, run.sessionId, "completed"))) return;
  await run.supabase.from("analytics_events").insert({
    workspace_id: run.context.workspaceId,
    flow_id: run.graph.flowId,
    contact_id: run.context.contactId,
    event_type: "flow_completed",
  });
}

async function cancelUnresumableSession(supabase: Client, sessionId: string, reason: string) {
  console.error(`Cancelling flow session ${sessionId}: ${reason}`);
  const { error } = await supabase
    .from("flow_sessions")
    .update({ status: "cancelled", waiting_for_input: false })
    .eq("id", sessionId);
  if (error) {
    // postgrest swallows network failures into { error }, so an unchecked
    // cancel can silently no-op and strand the session as active forever.
    // current_node_id has not advanced, so FlowLoadError lets callers retry.
    throw new FlowLoadError(
      `session ${sessionId} could not be cancelled (${reason}): ${error.message}`
    );
  }
}
