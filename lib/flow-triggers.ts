import type { Json, TriggerType } from "@/lib/types/database";
import type { KeywordEntry } from "@/lib/keywords";

/** The trigger types the flow builder can produce. */
export const BUILDER_TRIGGER_TYPES = [
  "keyword",
  "postback",
  "quick_reply",
  "welcome",
  "default",
  "comment_keyword",
  "story_reply",
  "story_mention",
  "ref_link",
] as const;

type BuilderTriggerType = (typeof BUILDER_TRIGGER_TYPES)[number];

const isBuilderTriggerType = (t: string): t is BuilderTriggerType =>
  (BUILDER_TRIGGER_TYPES as readonly string[]).includes(t);

export interface DesiredTrigger {
  flow_id: string;
  channel_id: string | null;
  type: TriggerType;
  config: Json;
  is_active: boolean;
  priority: number;
}

/**
 * Derive the `triggers` rows a published flow should have from its node graph.
 *
 * One node usually maps to one row. The exception is a `comment_keyword` node
 * with "also match in DMs", which emits a second row typed `keyword`: the
 * runtime matcher keys the DM path off that type, so this is what lets one flow
 * answer both a comment and a DM carrying the same keyword.
 */
export function buildDesiredTriggers(
  flowNodes: Array<Record<string, unknown>>,
  flowId: string,
): DesiredTrigger[] {
  return flowNodes
    .filter((n) => n?.type === "trigger")
    .flatMap((n) => {
      const data = (n.data ?? {}) as Record<string, any>;
      const nodeConfig = (data.config ?? {}) as Record<string, any>;
      const type = (data.triggerType ?? "keyword") as string;
      if (!isBuilderTriggerType(type)) return [];

      // The trigger panel stores keywords as data.keywords ([{ value, matchType }]);
      // older templates stored data.config.keywords ([string]). Blank ones are dropped.
      const keywords = ((data.keywords ?? nodeConfig.keywords ?? []) as KeywordEntry[]).filter((k) =>
        (typeof k === "string" ? k : k?.value)?.trim(),
      );
      // nodeId ties the row to its node: the entry point at runtime, and what
      // marks a row as managed by the builder rather than the Growth tab.
      const config: Record<string, any> = { nodeId: n.id };
      if (type === "keyword" || type === "comment_keyword" || type === "story_reply") {
        config.keywords = keywords;
        if (nodeConfig.matchType) config.matchType = nodeConfig.matchType;
      }
      if (type === "comment_keyword") {
        if (data.anyComment === true) config.anyComment = true;
        const postIds = data.postIds ?? nodeConfig.postIds;
        if (Array.isArray(postIds) && postIds.length > 0) config.postIds = postIds;
        const replyText = data.replyText ?? nodeConfig.replyText;
        if (typeof replyText === "string" && replyText.trim()) config.replyText = replyText;
      } else if (type === "postback" || type === "quick_reply") {
        const payload = data.payload ?? nodeConfig.payload;
        if (payload !== undefined) config.payload = payload;
      } else if (type === "ref_link") {
        config.ref = (data.ref ?? "").trim();
      } else if (type === "default" && typeof data.cooldownHours === "number") {
        config.cooldownHours = data.cooldownHours;
      }

      const row: DesiredTrigger = {
        flow_id: flowId,
        channel_id: typeof data.channelId === "string" && data.channelId ? data.channelId : null,
        type: type as TriggerType,
        config,
        is_active: true,
        priority: typeof nodeConfig.priority === "number" ? nodeConfig.priority : 0,
      };

      // postIds (post scoping) and replyText (the public reply on the comment)
      // are dropped from the DM row: a DM has neither a post nor a comment.
      if (type === "comment_keyword" && data.alsoMatchInDms === true && config.keywords?.length) {
        const { postIds: _postIds, replyText: _replyText, anyComment: _any, ...dmConfig } = config;
        return [row, { ...row, type: "keyword" as TriggerType, config: dmConfig }];
      }

      return [row];
    });
}

/** Whether a stored trigger row came from a flow's trigger node. */
export function isBuilderTrigger(row: { channel_id: string | null; config: Json }): boolean {
  const config = row.config as { nodeId?: unknown; source?: unknown } | null;
  // Rows published before nodeId existed were always workspace-wide, and Growth
  // rules did not have a source yet.
  return !!config?.nodeId || (row.channel_id === null && config?.source !== "growth");
}
