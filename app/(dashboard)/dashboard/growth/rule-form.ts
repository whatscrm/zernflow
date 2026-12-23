/** Converts comment rules between their stored config and the Growth form. */
import type { KeywordEntry, MatchType } from "@/lib/keywords";
import type { TriggerConfig } from "@/lib/flow-engine/trigger-matcher";

export interface RuleForm {
  /** Empty = all channels */
  channelId: string;
  flowId: string;
  keywords: string;
  matchType: MatchType;
  /** One variant per line */
  replyText: string;
  postIds: string;
}

export const keywordText = (k: KeywordEntry) => (typeof k === "string" ? k : (k?.value ?? "")).trim();

export const keywordMatchType = (k: KeywordEntry, config: TriggerConfig): MatchType =>
  (typeof k === "object" && k?.matchType) || config.matchType || "contains";

const split = (text: string, separator: RegExp) => [
  ...new Set(text.split(separator).map((s) => s.trim()).filter(Boolean)),
];

export const replyVariants = (text: string | undefined) => split(text ?? "", /\n/);

export function toForm(rule: { channel_id: string | null; flow_id: string; config: unknown }): RuleForm {
  const config = (rule.config ?? {}) as TriggerConfig;
  const keywords = (config.keywords ?? []).filter(keywordText);
  return {
    channelId: rule.channel_id ?? "",
    flowId: rule.flow_id,
    keywords: keywords.map(keywordText).join(", "),
    matchType: keywords[0] ? keywordMatchType(keywords[0], config) : "contains",
    replyText: config.replyText ?? "",
    postIds: (config.postIds ?? []).join(", "),
  };
}

/** The config to store. When editing, settings the form doesn't show stay as they were. */
export function toConfig(form: RuleForm, previous: TriggerConfig = {}): TriggerConfig {
  const { keywords: _k, matchType: _m, replyText: _r, postIds: _p, ...rest } = previous;
  const before = new Map(
    (previous.keywords ?? []).map((k) => [keywordText(k), keywordMatchType(k, previous)])
  );
  const typeChanged =
    toForm({ channel_id: null, flow_id: "", config: previous }).matchType !== form.matchType;
  const variants = replyVariants(form.replyText);
  const postIds = split(form.postIds, /[\s,]+/);
  return {
    ...rest,
    keywords: split(form.keywords, /[,\n]/).map((value) => ({
      value,
      // Keywords can have different match types; only a change in the form unifies them.
      matchType: (!typeChanged && before.get(value)) || form.matchType,
    })),
    ...(variants.length ? { replyText: variants.join("\n") } : {}),
    ...(postIds.length ? { postIds } : {}),
  };
}

/** Why the form can't be saved yet, or null. */
export function formProblem(form: RuleForm, previous: TriggerConfig = {}): string | null {
  if (!form.flowId) return "Choose the flow that answers.";
  if (!toConfig(form).keywords?.length && !previous.anyComment) return "Enter at least one keyword.";
  return null;
}
