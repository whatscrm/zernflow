/** Keyword matching shared by DMs, comments and the Test panel. */

export type MatchType = "exact" | "contains" | "startsWith" | "anywhere";

export type KeywordEntry = string | { value?: string; matchType?: MatchType };

export const MATCH_TYPE_OPTIONS: Array<{ value: MatchType; label: string }> = [
  { value: "contains", label: "Contains word" },
  { value: "exact", label: "Exact match" },
  { value: "startsWith", label: "Starts with" },
  { value: "anywhere", label: "Anywhere in text" },
];

// Scripts written without spaces: "whole word" has no meaning there.
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
}

const firstChar = (s: string) => Array.from(s)[0] ?? "";
const lastChar = (s: string) => Array.from(s).at(-1) ?? "";

/** True when `keyword` sits in `text` as a whole word or phrase, so "hi" does not match "this". */
function containsWord(text: string, keyword: string): boolean {
  if (UNSPACED_SCRIPT.test(keyword)) return text.includes(keyword);
  for (let at = text.indexOf(keyword); at !== -1; at = text.indexOf(keyword, at + 1)) {
    const before = lastChar(text.slice(0, at));
    const after = firstChar(text.slice(at + keyword.length));
    const startsClean = !WORD_CHAR.test(firstChar(keyword)) || !WORD_CHAR.test(before);
    const endsClean = !WORD_CHAR.test(lastChar(keyword)) || !WORD_CHAR.test(after);
    if (startsClean && endsClean) return true;
  }
  return false;
}

export function matchesKeyword(
  rawText: string,
  entry: KeywordEntry,
  fallback: MatchType = "contains"
): boolean {
  const text = normalize(rawText);
  const keyword = normalize((typeof entry === "string" ? entry : entry?.value) ?? "");
  // A blank keyword is a mistake in the flow, never "match everything".
  if (!text || !keyword) return false;
  const matchType = (typeof entry === "object" && entry?.matchType) || fallback;
  switch (matchType) {
    case "exact":
      // "Price!" and "price" are the same answer to a person.
      return text === keyword || text.replace(/[\s.!?…]+$/u, "") === keyword;
    case "startsWith":
      return (
        text.startsWith(keyword) && containsWord(text.slice(0, keyword.length + 2), keyword)
      );
    case "anywhere":
      return text.includes(keyword);
    default:
      return containsWord(text, keyword);
  }
}

export function matchesAnyKeyword(
  text: string,
  keywords: KeywordEntry[] | undefined,
  fallback?: MatchType
): boolean {
  return (keywords ?? []).some((k) => matchesKeyword(text, k, fallback));
}

// ── Workspace-wide control words ─────────────────────────────────────────────

export type GlobalKeywordAction = "unsubscribe" | "subscribe" | "human";

export interface GlobalKeyword {
  keyword: string;
  action?: GlobalKeywordAction;
}

/** The settings page used to save bare strings, which then crashed the webhook. */
export function parseGlobalKeywords(raw: unknown): GlobalKeyword[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): GlobalKeyword[] => {
    if (typeof entry === "string") return entry.trim() ? [{ keyword: entry.trim() }] : [];
    if (!entry || typeof entry !== "object") return [];
    const { keyword, action } = entry as Record<string, unknown>;
    if (typeof keyword !== "string" || !keyword.trim()) return [];
    const known = action === "unsubscribe" || action === "subscribe" || action === "human";
    return [{ keyword: keyword.trim(), ...(known ? { action } : {}) }];
  });
}

const DEFAULT_STOP_WORDS = ["stop", "unsubscribe"];
const DEFAULT_START_WORDS = ["start", "subscribe"];

export function matchGlobalKeyword(
  text: string | undefined,
  raw: unknown,
  isSubscribed: boolean
): GlobalKeywordAction | null {
  if (!text) return null;
  const keywords = parseGlobalKeywords(raw);
  const hit = keywords.find(
    (k) => k.action && matchesKeyword(text, { value: k.keyword, matchType: "exact" })
  );
  if (hit?.action) return hit.action;

  const isOneOf = (words: string[]) =>
    words.some((w) => matchesKeyword(text, { value: w, matchType: "exact" }));
  if (!keywords.some((k) => k.action === "unsubscribe") && isOneOf(DEFAULT_STOP_WORDS)) {
    return "unsubscribe";
  }
  // Only for people who opted out: otherwise "start" may be a normal flow keyword.
  if (!isSubscribed && isOneOf(DEFAULT_START_WORDS)) return "subscribe";
  return null;
}
