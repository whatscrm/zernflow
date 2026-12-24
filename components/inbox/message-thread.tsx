"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Send,
  Paperclip,
  Bot,
  BotOff,
  User,
  CheckCircle,
  Clock,
  RotateCcw,
  Loader2,
  Hand,
  Play,
  Sparkles,
  BookText,
  AlertCircle,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { isAutomationPaused } from "@/lib/automation-state";
import { firstNameOf } from "@/lib/flow-engine/variables";
import { platformLabel } from "@/lib/platforms";
import { PlatformIcon } from "@/components/platform-icon";
import { DirectChatActions } from "@/components/inbox/direct-chat-actions";
import type {
  Conversation,
  ConversationRow,
  Message,
  SavedReply,
  Teammate,
} from "@/components/inbox/shared";

const DAY_MS = 24 * 3_600_000;
/** Meta only accepts ordinary messages within 24h of the contact's last one. */
const WINDOWED_PLATFORMS = ["instagram", "facebook", "whatsapp"];

function formatMessageTime(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDateSeparator(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return date.toLocaleDateString([], {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

function shouldShowDateSeparator(
  current: Message,
  previous: Message | undefined
): boolean {
  if (!previous) return true;
  const currentDate = new Date(current.created_at).toDateString();
  const previousDate = new Date(previous.created_at).toDateString();
  return currentDate !== previousDate;
}

interface Attachment {
  type?: string;
  url?: string;
}

function AttachmentView({ attachment }: { attachment: Attachment }) {
  const { type = "file", url } = attachment;
  const [broken, setBroken] = useState(false);
  // Only web links: a contact controls what is in here.
  const href = url && /^https?:\/\//i.test(url) ? url : null;

  if (href && !broken && /image|photo|sticker|gif/i.test(type)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={href}
          alt="Image attachment"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="max-h-64 rounded-lg object-contain"
        />
      </a>
    );
  }
  if (href && !broken && /video|reel/i.test(type)) {
    return (
      <video
        src={href}
        controls
        preload="metadata"
        onError={() => setBroken(true)}
        className="max-h-64 rounded-lg"
      />
    );
  }
  if (href && !broken && /audio|voice/i.test(type)) {
    return <audio src={href} controls onError={() => setBroken(true)} className="max-w-full" />;
  }
  const label = type.replace(/_/g, " ");
  return (
    <span className="flex items-center gap-1 text-xs opacity-80">
      <Paperclip className="h-3 w-3" />
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="capitalize underline">
          {label}
        </a>
      ) : (
        <span className="capitalize">{label}</span>
      )}
    </span>
  );
}

function MessageBubble({ message }: { message: Message }) {
  const isInbound = message.direction === "inbound";
  const isBot = message.sent_by_flow_id !== null || message.sent_by_node_id !== null;
  const isTeammate = !isBot && message.sent_by_user_id !== null;
  const attachments = Array.isArray(message.attachments)
    ? (message.attachments as unknown as Attachment[]).filter(Boolean)
    : [];

  return (
    <div
      className={cn(
        "flex gap-2",
        isInbound ? "justify-start" : "justify-end"
      )}
    >
      {isInbound && (
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-muted">
          <User className="h-3.5 w-3.5 text-muted-foreground" />
        </div>
      )}

      <div className="max-w-[70%]">
        <div
          className={cn(
            "rounded-2xl px-4 py-2 text-sm",
            isInbound
              ? "rounded-tl-md bg-muted text-foreground"
              : "rounded-tr-md bg-primary text-primary-foreground",
            message.status === "pending" && "opacity-70"
          )}
        >
          {message.text && (
            <p className="whitespace-pre-wrap break-words">{message.text}</p>
          )}
          {attachments.length > 0 && (
            <div className={cn("space-y-1", message.text && "mt-1")}>
              {attachments.map((attachment, i) => (
                <AttachmentView key={i} attachment={attachment} />
              ))}
            </div>
          )}
          {!message.text && attachments.length === 0 && (
            <p className="text-xs italic opacity-70">Message type not supported here</p>
          )}
        </div>
        <div
          className={cn(
            "mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground",
            isInbound ? "justify-start" : "justify-end"
          )}
        >
          {!isInbound && (isBot || isTeammate) && (
            <span className="rounded-full bg-muted px-1.5 py-px font-medium">
              {isBot ? "Bot" : "Teammate"}
            </span>
          )}
          <span>
            {message.status === "pending" ? "Sending..." : formatMessageTime(message.created_at)}
          </span>
        </div>
      </div>

      {!isInbound && (
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-primary/10">
          {isBot ? (
            <Bot className="h-3.5 w-3.5 text-primary" />
          ) : (
            <User className="h-3.5 w-3.5 text-primary" />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The loaded history plus messages sent from here that it does not contain
 * yet. Each history entry accounts for at most one sent message, so sending
 * the same text twice still shows two.
 */
function combineMessages(history: Message[], sent: Message[]): Message[] {
  const used = new Set<string>();
  const missing = sent.filter((s) => {
    const match =
      history.find((h) => h.id === s.id && !used.has(h.id)) ??
      history.find(
        (h) =>
          !used.has(h.id) &&
          h.direction === "outbound" &&
          h.text?.trim() === s.text?.trim() &&
          Math.abs(Date.parse(h.created_at) - Date.parse(s.created_at)) < 60_000
      );
    if (match) used.add(match.id);
    return !match;
  });
  if (missing.length === 0) return history;
  return [...history, ...missing].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)
  );
}

/** Why a message can't be sent from here right now, or null if it can. */
function blockedNotice(
  conversation: Conversation,
  lastInbound: string | null,
  now: number
): string | null {
  if (!conversation.late_conversation_id) {
    return "This contact has only commented so far. You can write to them from here once they send a direct message.";
  }
  if (!now || !WINDOWED_PLATFORMS.includes(conversation.platform)) return null;
  if (!lastInbound || now - Date.parse(lastInbound) < DAY_MS) return null;
  return `The 24-hour reply window is closed: this contact last wrote ${new Date(
    lastInbound
  ).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. ${platformLabel(
    conversation.platform
  )} does not accept messages from here until they write again.`;
}

export function MessageThread({
  conversation,
  savedReplies,
  drafts,
  now,
  team,
  onChange,
}: {
  conversation: Conversation;
  savedReplies: SavedReply[];
  /** Unsent text by conversation id. */
  drafts: Map<string, string>;
  now: number;
  team: Teammate[];
  onChange: (change: Partial<ConversationRow>) => void;
}) {
  const conversationId = conversation.id;
  const [history, setHistory] = useState<Message[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sent, setSent] = useState<Message[]>([]);
  const [input, setInputState] = useState(() => drafts.get(conversationId) ?? "");
  const [sending, setSending] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [showReplies, setShowReplies] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const requestRef = useRef(0);

  const messages = useMemo(() => combineMessages(history ?? [], sent), [history, sent]);
  const paused = isAutomationPaused(conversation, now);
  // The loaded chat may know of a message whose notification never arrived.
  const lastInbound =
    [
      conversation.last_inbound_at,
      history?.findLast((m) => m.direction === "inbound")?.created_at ?? null,
    ]
      .filter((t) => t !== null)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const notice = blockedNotice(conversation, lastInbound, now);
  const canSend = !notice;
  const optedOut = conversation.contacts?.is_subscribed === false;

  const setInput = useCallback(
    (text: string) => {
      if (text) drafts.set(conversationId, text);
      else drafts.delete(conversationId);
      setInputState(text);
    },
    [drafts, conversationId]
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [input]);

  const loadMessages = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const res = await fetch(`/api/v1/messages?conversationId=${conversationId}`);
      const data = await res.json().catch(() => null);
      if (request !== requestRef.current) return; // A newer load is under way
      if (!res.ok || !Array.isArray(data)) {
        setLoadError(data?.error ?? `Failed to load messages (${res.status})`);
        return;
      }
      setHistory(data);
      setLoadError(null);
    } catch {
      if (request === requestRef.current) {
        setLoadError("Failed to load messages. Check your connection.");
      }
    }
  }, [conversationId]);

  // On opening, and whenever a message came in or went out.
  useEffect(() => {
    void (async () => {
      await loadMessages();
    })();
  }, [loadMessages, conversation.last_message_at]);

  // Scroll only when there is something new, not on every refresh
  const lastMessageId = messages.at(-1)?.id;
  const scrolledRef = useRef(false);
  useEffect(() => {
    if (!lastMessageId) return;
    messagesEndRef.current?.scrollIntoView({
      behavior: scrolledRef.current ? "smooth" : "auto",
    });
    scrolledRef.current = true;
  }, [lastMessageId]);

  async function updateConversationStatus(status: ConversationRow["status"]) {
    if (statusUpdating) return;
    setStatusUpdating(status);
    setActionError(null);
    const { error } = await createClient()
      .from("conversations")
      .update({ status })
      .eq("id", conversationId);
    if (error) setActionError("Failed to update the conversation status");
    else onChange({ status });
    setStatusUpdating(null);
  }

  async function updateConversation(body: {
    automation?: "pause" | "resume";
    hours?: number;
    needsHuman?: false;
    assignedTo?: string | null;
  }) {
    setUpdating(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/v1/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Update failed (${res.status})`);
      onChange(data as ConversationRow);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setUpdating(false);
    }
  }

  async function handleSend() {
    const text = input.trim();
    if (!text || sending || !canSend) return;

    setInput("");
    setSending(true);
    setActionError(null);

    const pendingId = `pending-${crypto.randomUUID()}`;
    setSent((prev) => [
      ...prev,
      {
        id: pendingId,
        conversation_id: conversationId,
        direction: "outbound",
        text,
        attachments: null,
        quick_reply_payload: null,
        postback_payload: null,
        callback_data: null,
        platform_message_id: null,
        sent_by_flow_id: null,
        sent_by_node_id: null,
        sent_by_user_id: null,
        status: "pending",
        created_at: new Date().toISOString(),
      },
    ]);

    try {
      const res = await fetch("/api/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Send failed (${res.status})`);
      setSent((prev) => prev.map((m) => (m.id === pendingId ? (data as Message) : m)));
    } catch (err) {
      setSent((prev) => prev.filter((m) => m.id !== pendingId));
      // Give the text back, in front of anything typed in the meantime. The
      // draft also survives if another conversation was opened by now.
      const typed = drafts.get(conversationId);
      setInput(typed ? `${text}\n${typed}` : text);
      setActionError(err instanceof Error ? err.message : "Failed to send the message");
    } finally {
      setSending(false);
    }
  }

  function insertReply(reply: SavedReply) {
    const firstName = firstNameOf(conversation.contacts?.display_name);
    const text = firstName
      ? reply.text.replace(/\{\{\s*first_name\s*\}\}/g, () => firstName)
      : // Without a usable name, "Hi {{first_name}}," becomes "Hi,"
        reply.text.replace(/ ?\{\{\s*first_name\s*\}\}/g, "");
    const typed = input.trimEnd();
    setInput(typed ? `${typed}\n${text}` : text);
    setShowReplies(false);
    textareaRef.current?.focus();
  }

  async function suggestReply() {
    setSuggesting(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/v1/conversations/${conversationId}/suggest`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.text) throw new Error(data.error || "No suggestion available");
      const typed = drafts.get(conversationId)?.trimEnd();
      setInput(typed ? `${typed}\n${data.text}` : data.text);
      textareaRef.current?.focus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No suggestion available");
    } finally {
      setSuggesting(false);
    }
  }

  const automationButton =
    "inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50";

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Header */}
      <div className="flex h-14 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-3">
          <div className="relative">
            {conversation.contacts?.avatar_url ? (
              <img
                src={conversation.contacts.avatar_url}
                alt=""
                className="h-8 w-8 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-sm font-medium">
                {conversation.contacts?.display_name?.[0]?.toUpperCase() ?? "?"}
              </div>
            )}
            <div className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-background bg-background">
              <PlatformIcon
                platform={conversation.platform}
                className="h-2.5 w-2.5"
                size={10}
              />
            </div>
          </div>
          <div>
            <p className="text-sm font-medium">
              {conversation.contacts?.display_name ?? "Unknown"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={conversation.assigned_to ?? ""}
            onChange={(e) => updateConversation({ assignedTo: e.target.value || null })}
            disabled={updating}
            aria-label="Assigned to"
            className="max-w-40 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
          >
            <option value="">Not assigned</option>
            {conversation.assigned_to && !team.some((t) => t.id === conversation.assigned_to) && (
              <option value={conversation.assigned_to}>Former teammate</option>
            )}
            {team.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10px] font-medium capitalize",
              conversation.status === "open"
                ? "bg-green-100 text-green-700"
                : conversation.status === "snoozed"
                ? "bg-yellow-100 text-yellow-700"
                : "bg-muted text-muted-foreground"
            )}
          >
            {conversation.status}
          </span>
          <div className="flex items-center gap-1">
            {conversation.status !== "closed" && (
              <button
                onClick={() => updateConversationStatus("closed")}
                disabled={!!statusUpdating}
                title="Close conversation"
                aria-label="Close conversation"
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              >
                {statusUpdating === "closed" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle className="h-3.5 w-3.5" />}
              </button>
            )}
            {conversation.status !== "snoozed" && (
              <button
                onClick={() => updateConversationStatus("snoozed")}
                disabled={!!statusUpdating}
                title="Snooze conversation"
                aria-label="Snooze conversation"
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              >
                {statusUpdating === "snoozed" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />}
              </button>
            )}
            {conversation.status !== "open" && (
              <button
                onClick={() => updateConversationStatus("open")}
                disabled={!!statusUpdating}
                title="Reopen conversation"
                aria-label="Reopen conversation"
                className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              >
                {statusUpdating === "open" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bot state */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        {paused ? (
          <>
            <BotOff className="h-3.5 w-3.5 text-orange-600" />
            <span>
              Bot paused{" "}
              {conversation.automation_paused_until
                ? `until ${new Date(conversation.automation_paused_until).toLocaleString([], {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}`
                : "until you resume it"}
            </span>
            <button
              onClick={() => updateConversation({ automation: "resume" })}
              disabled={updating}
              className={cn(automationButton, "ml-auto")}
            >
              <Play className="h-3 w-3" />
              Resume bot
            </button>
          </>
        ) : (
          <>
            <Bot className="h-3.5 w-3.5" />
            <span>Bot can reply here</span>
            <span className="ml-auto">Pause bot:</span>
            <button
              onClick={() => updateConversation({ automation: "pause", hours: 24 })}
              disabled={updating}
              className={automationButton}
            >
              24 h
            </button>
            <button
              onClick={() => updateConversation({ automation: "pause" })}
              disabled={updating}
              className={automationButton}
            >
              Until I resume
            </button>
          </>
        )}
      </div>

      {/* Handoff */}
      {conversation.needs_human && (
        <div className="flex items-start gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2 text-xs text-orange-800 dark:border-orange-900/50 dark:bg-orange-900/20 dark:text-orange-300">
          <Hand className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">This contact needs a person</p>
            {conversation.handoff_note && (
              <p className="mt-0.5 whitespace-pre-wrap break-words">{conversation.handoff_note}</p>
            )}
          </div>
          <button
            onClick={() => updateConversation({ needsHuman: false })}
            disabled={updating}
            className="shrink-0 rounded-md px-2 py-1 font-medium hover:bg-orange-100 disabled:opacity-50 dark:hover:bg-orange-900/40"
          >
            Mark as handled
          </button>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-2xl space-y-4">
          {loadError && (
            <div className="flex items-center justify-center gap-2 text-xs text-destructive">
              <AlertCircle className="h-3.5 w-3.5" />
              {loadError}
              <button onClick={() => void loadMessages()} className="font-medium underline">
                Retry
              </button>
            </div>
          )}
          {history === null && !loadError && (
            <div className="flex justify-center py-12">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
            </div>
          )}
          {history !== null && messages.length === 0 && (
            <p className="py-12 text-center text-sm text-muted-foreground">No messages yet</p>
          )}
          {messages.map((message, i) => (
            <div key={message.id}>
              {shouldShowDateSeparator(message, messages[i - 1]) && (
                <div className="my-4 flex items-center gap-3">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-[11px] text-muted-foreground">
                    {formatDateSeparator(message.created_at)}
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>
              )}
              <MessageBubble message={message} />
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-border p-4">
        <div className="mx-auto max-w-2xl space-y-2">
          {notice && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p>{notice}</p>
                {optedOut && (
                  <p className="mt-1 font-medium">This contact opted out of marketing messages.</p>
                )}
                <DirectChatActions contactId={conversation.contact_id} text={input} />
              </div>
            </div>
          )}
          {actionError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-400"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {actionError}
            </div>
          )}

          <div className="relative flex items-center gap-1">
            <button
              onClick={() => setShowReplies((open) => !open)}
              aria-expanded={showReplies}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            >
              <BookText className="h-3.5 w-3.5" />
              Saved replies
            </button>
            <button
              onClick={suggestReply}
              disabled={suggesting || !conversation.late_conversation_id}
              title="Drafts a reply for you to edit. Nothing is sent."
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
            >
              {suggesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {suggesting ? "Writing..." : "Suggest reply"}
            </button>
            {showReplies && (
              <div className="absolute bottom-full left-0 z-10 mb-1 max-h-64 w-80 overflow-y-auto rounded-lg border border-border bg-card py-1 shadow-lg">
                {savedReplies.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-muted-foreground">
                    No saved replies yet. Add them in Settings.
                  </p>
                ) : (
                  savedReplies.map((reply, i) => (
                    <button
                      key={i}
                      onClick={() => insertReply(reply)}
                      className="block w-full px-3 py-2 text-left hover:bg-accent"
                    >
                      <span className="block truncate text-xs font-medium">{reply.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {reply.text}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  // Without sending, Enter is just a new line
                  if (!canSend) return;
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={canSend ? "Type a message..." : "Write the message to take along..."}
              rows={1}
              className="w-full flex-1 resize-none rounded-lg border border-input bg-background px-4 py-2.5 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              style={{ maxHeight: 150 }}
            />
            <button
              onClick={handleSend}
              disabled={!input.trim() || sending || !canSend}
              aria-label="Send message"
              title={canSend ? undefined : "Cannot be sent from here"}
              className={cn(
                "flex h-10 w-10 items-center justify-center rounded-lg transition-colors",
                input.trim() && !sending && canSend
                  ? "bg-primary text-primary-foreground hover:opacity-90"
                  : "bg-muted text-muted-foreground"
              )}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
