import type { KeywordEntry, MatchType } from "@/lib/keywords";

export interface Keyword {
  value: string;
  matchType: MatchType;
}

/** Older templates keep trigger settings under data.config; the panel's own win. */
export function triggerSetting<T>(data: Record<string, unknown>, key: string): T | undefined {
  const config = (data.config ?? {}) as Record<string, unknown>;
  return (data[key] ?? config[key]) as T | undefined;
}

export function triggerKeywords(data: Record<string, unknown>): Keyword[] {
  const fallback = (data.config as { matchType?: MatchType } | undefined)?.matchType ?? "contains";
  return (triggerSetting<KeywordEntry[]>(data, "keywords") ?? []).flatMap((entry) => {
    const { value, matchType } = typeof entry === "string" ? { value: entry } : (entry ?? {});
    return value?.trim() ? [{ value, matchType: matchType ?? fallback }] : [];
  });
}
