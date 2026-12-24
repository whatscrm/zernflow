import type { NodeType, Platform } from "@/lib/types/database";
import type { KeywordEntry } from "@/lib/keywords";
import type { AnswerType, FlowCondition } from "./graph";

export interface FlowNode {
  id: string;
  type: NodeType;
  data: NodeData;
  position: { x: number; y: number };
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  label?: string;
}

export type NodeData =
  | TriggerNodeData
  | SendMessageNodeData
  | ConditionNodeData
  | DelayNodeData
  | TagNodeData
  | SetFieldNodeData
  | HttpRequestNodeData
  | GoToFlowNodeData
  | HumanTakeoverNodeData
  | ABSplitNodeData
  | SmartDelayNodeData
  | SubscribeNodeData
  | CommentReplyNodeData
  | PrivateReplyNodeData
  | AiResponseNodeData
  | EnrollSequenceNodeData
  | AskQuestionNodeData
  | SendToCrmNodeData;

export interface TriggerNodeData {
  triggerType: string;
  keywords?: KeywordEntry[];
  payload?: string;
}

export interface MessageButton {
  /** Stable id behind the button's branch handle on the canvas. */
  id?: string;
  title: string;
  type: "postback" | "url";
  payload?: string;
  url?: string;
}

export interface MessageItem {
  text?: string;
  /** Legacy image-only field, superseded by mediaUrl + mediaType. */
  imageUrl?: string;
  mediaUrl?: string;
  mediaType?: "image" | "video" | "audio";
  quickReplies?: Array<{ id?: string; title: string; payload: string }>;
  buttons?: MessageButton[];
  carousel?: {
    elements: Array<{
      imageUrl?: string;
      title: string;
      subtitle?: string;
      buttons?: MessageButton[];
    }>;
  };
}

export interface SendMessageNodeData {
  messages: MessageItem[];
}

export interface ConditionNodeData {
  conditions: FlowCondition[];
  logic: "and" | "or";
}

export interface DelayNodeData {
  duration: number;
  unit: "seconds" | "minutes" | "hours" | "days";
  /** Local time as typed in the panel, and the same moment in UTC. */
  waitUntil?: string;
  waitUntilUtc?: string;
}

export interface AskQuestionNodeData {
  question: string;
  answerType?: AnswerType;
  /** Custom field the answer is saved to; also available as {{field}}. */
  saveTo?: string;
  retryMessage?: string;
  maxRetries?: number;
  timeout?: number;
  timeoutUnit?: "minutes" | "hours" | "days";
}

export interface TagNodeData {
  tagName: string;
}

export interface SetFieldNodeData {
  fieldSlug: string;
  value: string;
}

export interface HttpRequestNodeData {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  responseVariable?: string;
}

export interface GoToFlowNodeData {
  flowId: string;
  returnAfter: boolean;
}

export interface HumanTakeoverNodeData {
  message?: string;
}

export interface SendToCrmNodeData {
  /** What the sales team should know. Supports {{variables}}. */
  note?: string;
}

export interface ABSplitNodeData {
  paths: Array<{ name: string; weight: number }>;
}

export interface SmartDelayNodeData {
  timeout: number;
  timeoutUnit: "minutes" | "hours" | "days";
}

export interface SubscribeNodeData {
  action: "subscribe" | "unsubscribe";
}

export interface CommentReplyNodeData {
  /** Text to reply to the comment with. Supports {{variable}} interpolation. */
  text: string;
}

export interface PrivateReplyNodeData {
  /** Text to send as a private DM to the commenter. Supports {{variable}} interpolation. */
  text: string;
  imageUrl?: string;
}

export interface AiResponseNodeData {
  label?: string;
  model: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  contextMessages: number;
  /**
   * The generated text is always stored in the ai_response variable. When false,
   * the node ONLY stores it (no send), so a later Send Message node can use
   * {{ai_response}} without double-sending. Defaults to true for back-compat.
   */
  sendDirectly?: boolean;
  /** Facts for this node only, on top of the workspace knowledge. */
  knowledge?: string;
  /** Hand the chat to a person when the AI can't answer. Defaults to true. */
  handoff?: boolean;
  handoffMessage?: string;
}

export interface EnrollSequenceNodeData {
  /** The ID of the sequence to enroll the contact into */
  sequenceId: string;
}

export interface IncomingMessage {
  text?: string;
  postbackPayload?: string;
  quickReplyPayload?: string;
  callbackData?: string;
  sender?: { id: string; name?: string; username?: string };
  storyReply?: boolean;
  storyMention?: boolean;
  /** ref code of an ig.me / m.me link or ad the person came from */
  ref?: string;
}

export interface FlowExecutionContext {
  triggerId: string;
  flowId: string;
  /** Trigger node to start from; flows can have several. */
  entryNodeId?: string;
  channelId: string;
  contactId: string;
  conversationId: string;
  workspaceId: string;
  incomingMessage: IncomingMessage;
  variables?: Record<string, unknown>;
  platform?: Platform;
  /** Instagram tells us with each DM; undefined when unknown. */
  isFollower?: boolean;
}

/** What a run did, so callers can report honestly. */
export interface FlowRunResult {
  /** False when the message was not used, so other triggers may still take it. */
  handled: boolean;
  sent: number;
  failed: number;
  /** Why automatic sending was refused or failed, if it was. */
  error?: string;
}
