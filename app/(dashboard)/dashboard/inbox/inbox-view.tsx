"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { MessageSquare, RefreshCw, User } from "lucide-react";
import { ConversationList } from "@/components/inbox/conversation-list";
import { MessageThread } from "@/components/inbox/message-thread";
import { ContactPanel } from "@/components/inbox/contact-panel";
import type { Conversation, SavedReply, Teammate } from "@/components/inbox/shared";
import { useNow } from "@/components/inbox/use-now";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { useConversations } from "./use-conversations";

export function InboxView({
  firstPage,
  linkedConversation,
  hasConversations,
  workspaceId,
  savedReplies,
  userId,
  team,
}: {
  firstPage: Conversation[];
  /** Opened from a link such as the contact page's. */
  linkedConversation: Conversation | null;
  hasConversations: boolean;
  workspaceId: string;
  savedReplies: SavedReply[];
  userId: string;
  team: Teammate[];
}) {
  const router = useRouter();
  const now = useNow();
  const inbox = useConversations({ workspaceId, userId, firstPage, linkedConversation, now });
  const { rows, patchRow } = inbox;
  const [selectedId, setSelectedId] = useState<string | null>(linkedConversation?.id ?? null);
  const [showContactPanel, setShowContactPanel] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  // Unsent text belongs to its conversation, so it can never go to someone else.
  const [drafts] = useState(() => new Map<string, string>());

  const selected = rows.find((c) => c.id === selectedId) ?? null;

  // Imports conversations that already exist in Zernio (e.g. from before the
  // webhook was registered), then reloads the list.
  async function handleSyncConversations() {
    setSyncing(true);
    setSyncError(null);
    try {
      const res = await fetch("/api/v1/channels/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok || data.error) {
        setSyncError(data.error || "Sync failed");
        return;
      }
      await inbox.reload();
      router.refresh();
    } catch {
      setSyncError("Failed to sync. Check your connection.");
    } finally {
      setSyncing(false);
    }
  }

  // An open conversation is read, also when messages arrive while it is open.
  const unreadId = selected && selected.unread_count > 0 ? selected.id : null;
  useEffect(() => {
    if (!unreadId) return;
    async function markRead() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", markRead);
      const { error } = await createClient()
        .from("conversations")
        .update({ unread_count: 0 })
        .eq("id", unreadId!);
      if (error) console.error("Failed to mark as read:", error);
      else patchRow(unreadId!, { unread_count: 0 });
    }
    document.addEventListener("visibilitychange", markRead);
    void markRead();
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [unreadId, patchRow]);

  return (
    <div className="flex h-full">
      {/* Left panel: Conversation list */}
      <div className="w-80 flex-shrink-0">
        <ConversationList
          conversations={inbox.visible}
          filter={inbox.filter}
          onFilterChange={inbox.setFilter}
          selectedId={selectedId}
          onSelect={(c) => setSelectedId(c.id)}
          now={now}
          loading={inbox.loading}
          error={inbox.error}
          hasMore={inbox.hasMore}
          onLoadMore={inbox.loadMore}
          team={team}
        />
      </div>

      {/* Center panel: Message thread */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Toggle contact panel button */}
        {selected && !showContactPanel && (
          <div className="flex shrink-0 justify-end border-b border-border px-2 py-1">
            <button
              onClick={() => setShowContactPanel(true)}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              aria-label="Show contact info"
            >
              <User className="h-3.5 w-3.5" />
              Contact info
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          {!hasConversations && rows.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <MessageSquare className="h-10 w-10 text-muted-foreground/40" />
              <p className="mt-3 text-sm font-medium text-muted-foreground">
                No conversations yet
              </p>
              <p className="mt-1 max-w-xs text-xs text-muted-foreground/70">
                If you already have conversations in Zernio, sync them to bring
                them into your inbox.
              </p>
              <button
                onClick={handleSyncConversations}
                disabled={syncing}
                className="mt-4 inline-flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <RefreshCw className={cn("h-4 w-4", syncing && "animate-spin")} />
                {syncing ? "Syncing..." : "Sync conversations"}
              </button>
              {syncError && (
                <p className="mt-2 text-xs text-destructive">{syncError}</p>
              )}
            </div>
          ) : selected ? (
            // The key gives every conversation its own thread: nothing loaded
            // for one contact can show up under another.
            <MessageThread
              key={selected.id}
              conversation={selected}
              savedReplies={savedReplies}
              drafts={drafts}
              now={now}
              team={team}
              onChange={(change) => patchRow(selected.id, change)}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center bg-background text-center">
              <MessageSquare className="h-12 w-12 text-muted-foreground/30" />
              <h3 className="mt-4 text-sm font-medium text-muted-foreground">
                Select a conversation
              </h3>
              <p className="mt-1 text-xs text-muted-foreground/70">
                Choose a conversation from the list to view messages
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right panel: Contact info */}
      {showContactPanel && selected?.contact_id && (
        <ContactPanel
          key={selected.id}
          contactId={selected.contact_id}
          conversationId={selected.id}
          userId={userId}
          team={team}
          workspaceId={workspaceId}
          onClose={() => setShowContactPanel(false)}
        />
      )}
    </div>
  );
}
