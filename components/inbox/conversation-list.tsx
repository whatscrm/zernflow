"use client";

import { Search, MessageSquare, Loader2, Hand, BotOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { isAutomationPaused } from "@/lib/automation-state";
import { teammateName } from "@/components/inbox/shared";
import { PlatformIcon } from "@/components/platform-icon";
import type { Conversation, InboxFilter, Teammate } from "@/components/inbox/shared";

function formatTime(dateStr: string | null, now: number): string {
  if (!dateStr || !now) return "";
  const date = new Date(dateStr);
  const diffMs = now - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) {
    return date.toLocaleDateString([], { weekday: "short" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

const ATTENTION_FILTERS = [
  { value: "needs_human", label: "Needs a person", icon: Hand },
  { value: "paused", label: "Bot paused", icon: BotOff },
] as const;

export function ConversationList({
  conversations,
  filter,
  onFilterChange,
  selectedId,
  onSelect,
  now,
  loading,
  error,
  hasMore,
  onLoadMore,
  team,
}: {
  conversations: Conversation[];
  filter: InboxFilter;
  onFilterChange: (change: Partial<InboxFilter>) => void;
  selectedId: string | null;
  onSelect: (conversation: Conversation) => void;
  now: number;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  onLoadMore: () => void;
  team: Teammate[];
}) {
  return (
    <div className="flex h-full flex-col border-r border-border bg-background">
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <h2 className="text-sm font-semibold">Inbox</h2>
        <span className="text-xs text-muted-foreground">
          {conversations.length}
          {hasMore ? "+" : ""} conversation{conversations.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Search */}
      <div className="p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search conversations..."
            value={filter.search}
            onChange={(e) => onFilterChange({ search: e.target.value })}
            className="w-full rounded-lg border border-input bg-background py-2 pl-9 pr-3 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
      </div>

      {/* Status filter */}
      <div className="flex gap-1 px-3 pb-2">
        {(["all", "open", "closed", "snoozed"] as const).map((status) => (
          <button
            key={status}
            onClick={() => onFilterChange({ status })}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors",
              filter.status === status
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            )}
          >
            {status}
          </button>
        ))}
      </div>

      {/* Assignee filter */}
      <div className="px-3 pb-2">
        <select
          value={filter.assignee}
          onChange={(e) =>
            onFilterChange({ assignee: e.target.value as InboxFilter["assignee"] })
          }
          aria-label="Whose chats"
          className="w-full rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="anyone">Everyone&apos;s chats</option>
          <option value="me">My chats</option>
          <option value="nobody">Not assigned</option>
        </select>
      </div>

      {/* Attention filter */}
      <div className="flex gap-1 px-3 pb-2">
        {ATTENTION_FILTERS.map(({ value, label, icon: Icon }) => {
          const active = filter.attention === value;
          return (
            <button
              key={value}
              onClick={() => onFilterChange({ attention: active ? "any" : value })}
              aria-pressed={active}
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              )}
            >
              <Icon className="h-3 w-3" />
              {label}
            </button>
          );
        })}
      </div>

      {/* Conversation list */}
      <div className="flex-1 overflow-y-auto">
        {error && (
          <p className="px-3 py-2 text-center text-xs text-destructive">{error}</p>
        )}
        {conversations.length === 0 && loading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : conversations.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <MessageSquare className="h-8 w-8 text-muted-foreground/50" />
            <p className="mt-2 text-sm text-muted-foreground">No conversations found</p>
          </div>
        ) : (
          conversations.map((conversation) => (
            <button
              key={conversation.id}
              onClick={() => onSelect(conversation)}
              className={cn(
                "flex w-full items-start gap-3 border-b border-border p-3 text-left transition-colors hover:bg-accent/50",
                selectedId === conversation.id && "bg-accent"
              )}
            >
              {/* Avatar with platform badge */}
              <div className="relative flex-shrink-0">
                {conversation.contacts?.avatar_url ? (
                  <img
                    src={conversation.contacts.avatar_url}
                    alt=""
                    className="h-10 w-10 rounded-full object-cover"
                  />
                ) : (
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-sm font-medium">
                    {conversation.contacts?.display_name?.[0]?.toUpperCase() ?? "?"}
                  </div>
                )}
                <div className="absolute -bottom-0.5 -right-0.5 flex h-4.5 w-4.5 items-center justify-center rounded-full border-2 border-background bg-background">
                  <PlatformIcon
                    platform={conversation.platform}
                    className="h-3 w-3"
                    size={12}
                  />
                </div>
              </div>

              {/* Content */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between">
                  <p className="truncate text-sm font-medium">
                    {conversation.contacts?.display_name ?? "Unknown"}
                  </p>
                  <span
                    suppressHydrationWarning
                    className="flex-shrink-0 text-[11px] text-muted-foreground"
                  >
                    {formatTime(conversation.last_message_at, now)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {conversation.last_message_preview ?? "No messages yet"}
                  </p>
                  <span className="ml-2 flex flex-shrink-0 items-center gap-1">
                  {conversation.assigned_to && (
                    <span
                      title={`Assigned to ${teammateName(team, conversation.assigned_to)}`}
                      className="flex h-4.5 w-4.5 items-center justify-center rounded-full bg-muted text-[9px] font-semibold text-muted-foreground"
                    >
                      {teammateName(team, conversation.assigned_to)[0]?.toUpperCase()}
                    </span>
                  )}
                  {conversation.needs_human ? (
                    <Hand
                      className="h-3.5 w-3.5 text-orange-600"
                      aria-label="Needs a person"
                    />
                  ) : isAutomationPaused(conversation, now) ? (
                    <BotOff
                      className="h-3.5 w-3.5 text-muted-foreground"
                      aria-label="Bot paused"
                    />
                  ) : null}
                  {conversation.unread_count > 0 && (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">
                      {conversation.unread_count}
                    </span>
                  )}
                  </span>
                </div>
              </div>
            </button>
          ))
        )}
        {hasMore && (
          <button
            onClick={onLoadMore}
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 py-3 text-xs font-medium text-primary hover:bg-accent/50 disabled:opacity-50"
          >
            {loading && <Loader2 className="h-3 w-3 animate-spin" />}
            {loading ? "Loading..." : "Load more"}
          </button>
        )}
      </div>
    </div>
  );
}
