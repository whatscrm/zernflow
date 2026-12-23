import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { IncomingMessage } from "./types";
import { matchesAnyKeyword, type KeywordEntry, type MatchType } from "@/lib/keywords";

export type Trigger = Database["public"]["Tables"]["triggers"]["Row"];

export interface TriggerConfig {
  keywords?: KeywordEntry[];
  matchType?: MatchType;
  payload?: string;
  ref?: string;
  postIds?: string[];
  replyText?: string;
  anyComment?: boolean;
  /** Trigger node this row was published from. */
  nodeId?: string;
  /** "growth": made on the Growth tab, so publishing a flow leaves it alone. */
  source?: "growth";
  /** default trigger: hours of quiet per contact between two replies. 0 = answer every message. */
  cooldownHours?: number;
}

export const DEFAULT_REPLY_COOLDOWN_HOURS = 24;

export const triggerConfig = (t: Pick<Trigger, "config">) => (t.config ?? {}) as TriggerConfig;

export interface CommentForMatching {
  text: string;
  postId: string;
  platformPostId?: string;
  isReply?: boolean;
}

/**
 * Returns the first trigger that applies to the comment. Keyword triggers win
 * over "any comment" ones; within each, array order counts (callers pass them
 * pre-sorted by priority).
 */
export function matchCommentTrigger(
  triggers: Trigger[],
  comment: CommentForMatching,
): Trigger | null {
  if (!comment.text.trim()) return null;
  const inScope = triggers.filter((trigger) => {
    const { postIds } = triggerConfig(trigger);
    return (
      !postIds?.length ||
      postIds.includes(comment.postId) ||
      (!!comment.platformPostId && postIds.includes(comment.platformPostId))
    );
  });
  return (
    inScope.find((t) =>
      matchesAnyKeyword(comment.text, triggerConfig(t).keywords, triggerConfig(t).matchType),
    ) ??
    // People answering each other under a post are not talking to the brand.
    (comment.isReply ? null : inScope.find((t) => triggerConfig(t).anyComment === true)) ??
    null
  );
}

/** Active triggers of published flows for a channel, highest priority first. */
export async function loadTriggers(
  supabase: SupabaseClient<Database>,
  { channelId, workspaceId }: { channelId: string; workspaceId: string }
): Promise<Trigger[]> {
  // Triggers with null channel_id are workspace-wide, NOT global: the flows
  // join must be pinned to the channel's workspace or one tenant's triggers
  // (and flows) would run on another tenant's channels.
  const { data, error } = await supabase
    .from("triggers")
    .select("*, flows!inner(status, workspace_id)")
    .or(`channel_id.eq.${channelId},channel_id.is.null`)
    .eq("is_active", true)
    .eq("flows.status", "published")
    .eq("flows.workspace_id", workspaceId)
    .order("priority", { ascending: false });
  if (error) throw new Error(`triggers could not be loaded: ${error.message}`);
  return (data as unknown as Trigger[] | null) ?? [];
}

/**
 * A trigger the contact asked for: a button, a link, a story interaction or a
 * keyword. These may answer at any time.
 */
export function matchExplicitTrigger(
  triggers: Trigger[],
  message: IncomingMessage
): Trigger | null {
  const payload = message.postbackPayload ?? message.quickReplyPayload ?? message.callbackData;
  if (payload) {
    const kind = message.quickReplyPayload ? "quick_reply" : "postback";
    const samePayload = (t: Trigger) => triggerConfig(t).payload === payload;
    // Our adapter may turn buttons into chips, so the other kind counts too.
    const match =
      triggers.find((t) => t.type === kind && samePayload(t)) ??
      triggers.find((t) => (t.type === "postback" || t.type === "quick_reply") && samePayload(t));
    if (match) return match;
  }

  if (message.ref) {
    const ref = message.ref.trim().toLowerCase();
    const match = triggers.find(
      (t) => t.type === "ref_link" && triggerConfig(t).ref?.trim().toLowerCase() === ref
    );
    if (match) return match;
  }

  if (message.storyMention) {
    const match = triggers.find((t) => t.type === "story_mention");
    if (match) return match;
  }

  const byKeyword = (t: Trigger) =>
    !!message.text && matchesAnyKeyword(message.text, triggerConfig(t).keywords, triggerConfig(t).matchType);

  if (message.storyReply) {
    const storyTriggers = triggers.filter((t) => t.type === "story_reply");
    const hasWords = (t: Trigger) => !!triggerConfig(t).keywords?.length;
    const match =
      storyTriggers.find((t) => hasWords(t) && byKeyword(t)) ??
      storyTriggers.find((t) => !hasWords(t));
    if (match) return match;
  }

  return triggers.find((t) => t.type === "keyword" && byKeyword(t)) ?? null;
}

/**
 * Welcome and default flows answer people who did not ask for anything
 * specific, so they are held to stricter rules: only a real text message
 * counts. Story reactions, shared posts, stickers and photos never do.
 */
export function isPlainTextMessage(message: IncomingMessage): boolean {
  return (
    !!message.text?.trim() &&
    !message.storyMention &&
    !message.storyReply &&
    !message.postbackPayload &&
    !message.quickReplyPayload &&
    !message.callbackData
  );
}

export async function matchTrigger(
  supabase: SupabaseClient<Database>,
  {
    channelId,
    workspaceId,
    contactId,
    message,
    allowUnprompted,
    isFirstMessage,
  }: {
    channelId: string;
    workspaceId: string;
    contactId: string;
    message: IncomingMessage;
    /** False when welcome/default flows must stay quiet (opted out, flow running). */
    allowUnprompted: boolean;
    /** Only asked when a welcome trigger exists, because it needs a lookup. */
    isFirstMessage: () => Promise<boolean>;
  }
): Promise<Trigger | null> {
  const triggers = await loadTriggers(supabase, { channelId, workspaceId });
  const explicit = matchExplicitTrigger(triggers, message);
  if (explicit) return explicit;
  if (!allowUnprompted || !isPlainTextMessage(message)) return null;

  const welcome = triggers.find((t) => t.type === "welcome");
  if (welcome && (await isFirstMessage())) return welcome;

  const fallback = triggers.find((t) => t.type === "default");
  if (!fallback) return null;
  const hours = triggerConfig(fallback).cooldownHours ?? DEFAULT_REPLY_COOLDOWN_HOURS;
  if (hours > 0 && (await repliedRecently(supabase, { workspaceId, contactId, channelId, hours }))) {
    return null;
  }
  return fallback;
}

/** Whether a default reply already started for this contact within the last `hours`. */
async function repliedRecently(
  supabase: SupabaseClient<Database>,
  {
    workspaceId,
    contactId,
    channelId,
    hours,
  }: { workspaceId: string; contactId: string; channelId: string; hours: number }
): Promise<boolean> {
  const { count, error } = await supabase
    .from("analytics_events")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("contact_id", contactId)
    .eq("event_type", "flow_started")
    .contains("metadata", { triggerType: "default", channelId })
    .gte("created_at", new Date(Date.now() - hours * 3_600_000).toISOString());
  // Unknown counts as "yes": staying quiet is the safe mistake.
  return !!error || (count ?? 0) > 0;
}
