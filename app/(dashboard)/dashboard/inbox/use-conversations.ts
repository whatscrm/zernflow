"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  DEFAULT_FILTER,
  PAGE_SIZE,
  byLatestMessage,
  matchesFilter,
  type Conversation,
  type ConversationRow,
  type InboxFilter,
} from "@/components/inbox/shared";

/** Adds rows to the list, replacing older copies of the same conversations. */
function mergeRows(current: Conversation[], incoming: Conversation[]): Conversation[] {
  const byId = new Map(current.map((c) => [c.id, c]));
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()].sort(byLatestMessage);
}

async function fetchPage(
  workspaceId: string,
  userId: string,
  filter: InboxFilter,
  after: Conversation | null
): Promise<Conversation[]> {
  const supabase = createClient();
  let query = supabase
    .from("conversations")
    .select("*, contacts(*)")
    .eq("workspace_id", workspaceId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(PAGE_SIZE);

  if (filter.status !== "all") query = query.eq("status", filter.status);
  if (filter.attention === "needs_human") query = query.eq("needs_human", true);
  if (filter.assignee === "me") query = query.eq("assigned_to", userId);
  if (filter.assignee === "nobody") query = query.is("assigned_to", null);
  if (filter.attention === "paused") {
    query = query
      .eq("is_automation_paused", true)
      .or(`automation_paused_until.is.null,automation_paused_until.gt.${new Date().toISOString()}`);
  }

  // Commas, brackets and quotes would end the filter and start another one.
  const search = filter.search.replace(/[,()"\\%*]/g, " ").trim();
  if (search) {
    const { data: contacts, error } = await supabase
      .from("contacts")
      .select("id")
      .eq("workspace_id", workspaceId)
      .ilike("display_name", `%${search}%`)
      .order("last_interaction_at", { ascending: false, nullsFirst: false })
      .limit(100);
    if (error) throw new Error(error.message);
    const ids = (contacts ?? []).map((c) => c.id);
    query = query.or(
      `last_message_preview.ilike.%${search}%${ids.length ? `,contact_id.in.(${ids.join(",")})` : ""}`
    );
  }

  // Continue after the last row instead of at an offset: the list moves
  // whenever a message arrives, and an offset would then skip conversations.
  if (after?.last_message_at) {
    const at = after.last_message_at;
    query = query.or(
      `last_message_at.lt."${at}",and(last_message_at.eq."${at}",id.gt.${after.id}),last_message_at.is.null`
    );
  } else if (after) {
    query = query.is("last_message_at", null).gt("id", after.id);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as Conversation[];
}

export function useConversations({
  workspaceId,
  userId,
  firstPage,
  linkedConversation,
  now,
}: {
  workspaceId: string;
  userId: string;
  firstPage: Conversation[];
  linkedConversation: Conversation | null;
  now: number;
}) {
  const [rows, setRows] = useState(() =>
    mergeRows(firstPage, linkedConversation ? [linkedConversation] : [])
  );
  const [filter, setFilterState] = useState<InboxFilter>(DEFAULT_FILTER);
  const [cursor, setCursor] = useState<Conversation | null>(firstPage.at(-1) ?? null);
  const [hasMore, setHasMore] = useState(firstPage.length === PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const filterRef = useRef(DEFAULT_FILTER);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(
    async (nextFilter: InboxFilter, after: Conversation | null) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const page = await fetchPage(workspaceId, userId, nextFilter, after);
        if (request !== requestRef.current) return; // The filter changed meanwhile
        setRows((prev) => mergeRows(prev, page));
        setCursor(page.at(-1) ?? after);
        setHasMore(page.length === PAGE_SIZE);
      } catch (err) {
        if (request !== requestRef.current) return;
        console.error("Failed to load conversations:", err);
        setError("Could not load conversations.");
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [workspaceId, userId]
  );

  const setFilter = useCallback(
    (change: Partial<InboxFilter>) => {
      const next = { ...filterRef.current, ...change };
      filterRef.current = next;
      setFilterState(next);
      setHasMore(false);
      requestRef.current++; // Drop answers to the previous filter
      setLoading(true);
      clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(
        () => void load(next, null),
        change.search === undefined ? 0 : 300
      );
    },
    [load]
  );
  useEffect(() => () => clearTimeout(searchTimer.current), []);

  const reload = useCallback(() => load(filterRef.current, null), [load]);

  const patchRow = useCallback((id: string, change: Partial<ConversationRow>) => {
    setRows((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ...change } : c)).sort(byLatestMessage)
    );
  }, []);

  const knownIds = useRef(new Set<string>());
  useEffect(() => {
    knownIds.current = new Set(rows.map((c) => c.id));
  }, [rows]);

  useEffect(() => {
    const supabase = createClient();
    let connectedBefore = false;

    const channel = supabase
      .channel(`inbox-${workspaceId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "conversations",
          filter: `workspace_id=eq.${workspaceId}`,
        },
        async (payload) => {
          if (payload.eventType === "DELETE") {
            const id = (payload.old as { id?: string }).id;
            setRows((prev) => prev.filter((c) => c.id !== id));
            return;
          }
          const row = payload.new as ConversationRow;
          if (knownIds.current.has(row.id)) {
            patchRow(row.id, row);
            return;
          }
          // New, or older than what is loaded: fetch it with its contact.
          const { data } = await supabase
            .from("conversations")
            .select("*, contacts(*)")
            .eq("id", row.id)
            .maybeSingle();
          if (data) setRows((prev) => mergeRows(prev, [data as Conversation]));
        }
      )
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        // Changes made while the connection was down are not sent again.
        if (connectedBefore) void reload();
        connectedBefore = true;
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [workspaceId, patchRow, reload]);

  const visible = useMemo(
    () => rows.filter((c) => matchesFilter(c, filter, now, userId)),
    [rows, filter, now, userId]
  );

  return {
    rows,
    visible,
    filter,
    setFilter,
    hasMore,
    loading,
    error,
    loadMore: () => load(filterRef.current, cursor),
    reload,
    patchRow,
  };
}
