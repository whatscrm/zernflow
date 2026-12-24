import type { Database } from "@/lib/types/database";
import { isAutomationPaused } from "@/lib/automation-state";

export type ConversationRow = Database["public"]["Tables"]["conversations"]["Row"];
export type Conversation = ConversationRow & {
  contacts: Database["public"]["Tables"]["contacts"]["Row"] | null;
};
export type Message = Database["public"]["Tables"]["messages"]["Row"];

export interface SavedReply {
  title: string;
  text: string;
}

export type StatusFilter = "all" | "open" | "closed" | "snoozed";
export type AttentionFilter = "any" | "needs_human" | "paused";
export type AssigneeFilter = "anyone" | "me" | "nobody";

export interface Teammate {
  id: string;
  name: string;
}

export interface InboxFilter {
  status: StatusFilter;
  attention: AttentionFilter;
  assignee: AssigneeFilter;
  search: string;
}

export const DEFAULT_FILTER: InboxFilter = {
  status: "open",
  attention: "any",
  assignee: "anyone",
  search: "",
};
export const PAGE_SIZE = 50;

/** The same conditions the database query applies, for rows that are already loaded. */
export function matchesFilter(
  c: Conversation,
  filter: InboxFilter,
  now: number,
  userId: string
): boolean {
  if (filter.status !== "all" && c.status !== filter.status) return false;
  if (filter.attention === "needs_human" && !c.needs_human) return false;
  if (filter.attention === "paused" && !isAutomationPaused(c, now)) return false;
  if (filter.assignee === "me" && c.assigned_to !== userId) return false;
  if (filter.assignee === "nobody" && c.assigned_to) return false;
  const q = filter.search.trim().toLowerCase();
  if (!q) return true;
  return (
    (c.contacts?.display_name?.toLowerCase().includes(q) ?? false) ||
    (c.last_message_preview?.toLowerCase().includes(q) ?? false)
  );
}

export function byLatestMessage(a: Conversation, b: Conversation): number {
  const at = a.last_message_at ? Date.parse(a.last_message_at) : 0;
  const bt = b.last_message_at ? Date.parse(b.last_message_at) : 0;
  return bt - at || a.id.localeCompare(b.id);
}

export const teammateName = (team: Teammate[], id: string | null) =>
  team.find((t) => t.id === id)?.name ?? "Former teammate";
