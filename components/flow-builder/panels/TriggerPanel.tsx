"use client";

import { useState } from "react";
import { Check, Copy, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { MATCH_TYPE_OPTIONS, type MatchType } from "@/lib/keywords";
import type { TriggerType } from "@/lib/types/database";
import { Field, Toggle, VariablePicker, inputClass } from "./fields";
import { triggerKeywords, triggerSetting, type Keyword } from "./trigger-data";
import { useBuilderRows } from "./use-builder-rows";

interface TriggerPanelProps {
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}

const triggerTypes: Array<{ value: TriggerType; label: string; description: string }> = [
  { value: "keyword", label: "Keyword", description: "Someone sends a message with one of your keywords" },
  { value: "comment_keyword", label: "Comment", description: "Someone comments on your post" },
  { value: "story_reply", label: "Story Reply", description: "Someone replies to your story" },
  { value: "story_mention", label: "Story Mention", description: "Someone mentions you in their story" },
  { value: "ref_link", label: "Link", description: "Someone opens your chat through a link you share" },
  { value: "welcome", label: "Welcome Message", description: "Someone messages you for the first time" },
  { value: "default", label: "Default Reply", description: "A message matches no other trigger" },
  { value: "postback", label: "Button Click", description: "Someone taps a button with a set payload" },
  { value: "quick_reply", label: "Quick Reply", description: "Someone taps a quick reply with a set payload" },
];

const COOLDOWNS = [
  { hours: 24, label: "At most once every 24 hours per person" },
  { hours: 168, label: "At most once every 7 days per person" },
  { hours: 0, label: "Every message" },
];

export function TriggerPanel({ data, onChange }: TriggerPanelProps) {
  const triggerType = (data.triggerType as string) || "keyword";
  const isComment = triggerType === "comment_keyword";
  const anyComment = isComment && data.anyComment === true;
  const showKeywords =
    triggerType === "keyword" || triggerType === "story_reply" || (isComment && !anyComment);
  const { rows: channels, loading } = useBuilderRows("channels");
  const channelId = (data.channelId as string) || "";
  const set = (patch: Record<string, unknown>) => onChange({ ...data, ...patch });

  return (
    <div className="space-y-5">
      <Field label="Start this flow when">
        <div className="space-y-1.5">
          {triggerTypes.map((t) => (
            <label
              key={t.value}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                triggerType === t.value
                  ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950"
                  : "border-border bg-card hover:border-input"
              )}
            >
              <input
                type="radio"
                name="triggerType"
                value={t.value}
                checked={triggerType === t.value}
                onChange={() => set({ triggerType: t.value })}
                className="mt-0.5 h-4 w-4 shrink-0 border-input text-emerald-500 focus:ring-emerald-500"
              />
              <div>
                <p className="text-sm font-medium text-foreground">{t.label}</p>
                <p className="text-xs text-muted-foreground">{t.description}</p>
              </div>
            </label>
          ))}
        </div>
      </Field>

      <Field label="Account">
        <select
          value={channelId}
          onChange={(e) => set({ channelId: e.target.value || undefined })}
          className={inputClass}
        >
          <option value="">All accounts</option>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.username ? `@${c.username}` : c.display_name || "Account"} ({c.platform})
            </option>
          ))}
          {channelId && !loading && !channels.some((c) => c.id === channelId) && (
            <option value={channelId}>Account no longer connected</option>
          )}
        </select>
      </Field>

      {isComment && (
        <Toggle
          checked={anyComment}
          onChange={(checked) => set({ anyComment: checked })}
          label="Any comment"
          description="Answer every comment, not only those with a keyword."
        />
      )}

      {showKeywords && <KeywordEditor data={data} triggerType={triggerType} set={set} />}

      {isComment && <CommentSettings data={data} set={set} />}

      {triggerType === "ref_link" && (
        <RefLink
          code={(data.ref as string) || ""}
          onChange={(ref) => set({ ref })}
          channel={
            channels.find((c) => c.id === channelId) ??
            channels.find((c) => c.platform === "instagram" && c.username)
          }
        />
      )}

      {triggerType === "default" && (
        <Field
          label="How often"
          hint="This reply goes to any message nothing else understood, including personal ones. A pause keeps it from interrupting a normal conversation again and again."
        >
          <select
            value={String(data.cooldownHours ?? 24)}
            onChange={(e) => set({ cooldownHours: Number(e.target.value) })}
            className={inputClass}
          >
            {COOLDOWNS.map((c) => (
              <option key={c.hours} value={c.hours}>
                {c.label}
              </option>
            ))}
            {typeof data.cooldownHours === "number" &&
              !COOLDOWNS.some((c) => c.hours === data.cooldownHours) && (
                <option value={data.cooldownHours}>Once every {data.cooldownHours} hours</option>
              )}
          </select>
        </Field>
      )}

      {(triggerType === "postback" || triggerType === "quick_reply") && (
        <Field
          label="Payload"
          hint="Must equal the payload set on the button. Buttons inside this flow don't need it: connect them on the canvas instead."
        >
          <input
            type="text"
            value={triggerSetting<string>(data, "payload") ?? ""}
            onChange={(e) => set({ payload: e.target.value })}
            placeholder="Enter payload value..."
            className={inputClass}
          />
        </Field>
      )}
    </div>
  );
}

function KeywordEditor({
  data,
  triggerType,
  set,
}: {
  data: Record<string, unknown>;
  triggerType: string;
  set: (patch: Record<string, unknown>) => void;
}) {
  const keywords = triggerKeywords(data);
  const [newKeyword, setNewKeyword] = useState("");
  const [newMatchType, setNewMatchType] = useState<MatchType>("contains");
  const save = (next: Keyword[]) => set({ keywords: next });

  function add() {
    const typed = newKeyword.split(",").map((k) => k.trim()).filter(Boolean);
    if (typed.length === 0) return;
    save([...keywords, ...typed.map((value) => ({ value, matchType: newMatchType }))]);
    setNewKeyword("");
  }

  return (
    <Field
      label={triggerType === "story_reply" ? "Keywords (optional)" : "Keywords"}
      hint={
        triggerType === "story_reply" && keywords.length === 0
          ? "Without keywords, every story reply starts this flow."
          : "Press Enter to add; separate several with commas. “Contains word” matches whole words, so “hi” does not match “this”."
      }
    >
      {keywords.length > 0 && (
        <div className="mb-3 space-y-2">
          {keywords.map((keyword, index) => (
            <div
              key={index}
              className="flex items-center gap-2 rounded-lg border border-border bg-card p-2"
            >
              <span className="flex-1 truncate text-sm text-foreground">{keyword.value}</span>
              <MatchTypeSelect
                value={keyword.matchType}
                onChange={(matchType) =>
                  save(keywords.map((k, i) => (i === index ? { ...k, matchType } : k)))
                }
              />
              <button
                type="button"
                aria-label={`Remove ${keyword.value}`}
                onClick={() => save(keywords.filter((_, i) => i !== index))}
                className="rounded p-1 text-muted-foreground/60 hover:bg-muted hover:text-muted-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="space-y-2">
        <input
          type="text"
          value={newKeyword}
          onChange={(e) => setNewKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          placeholder="Enter keyword..."
          className={inputClass}
        />
        <div className="flex items-center gap-2">
          <MatchTypeSelect value={newMatchType} onChange={setNewMatchType} className="flex-1 py-2" />
          <button
            type="button"
            aria-label="Add keyword"
            onClick={add}
            disabled={!newKeyword.trim()}
            className="rounded-lg bg-emerald-500 p-2 text-white transition-colors hover:bg-emerald-600 disabled:opacity-40"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>
    </Field>
  );
}

function MatchTypeSelect({
  value,
  onChange,
  className,
}: {
  value: MatchType;
  onChange: (value: MatchType) => void;
  className?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as MatchType)}
      className={cn("rounded border border-border bg-muted px-2 py-1 text-xs text-foreground", className)}
    >
      {MATCH_TYPE_OPTIONS.map((m) => (
        <option key={m.value} value={m.value}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

function CommentSettings({
  data,
  set,
}: {
  data: Record<string, unknown>;
  set: (patch: Record<string, unknown>) => void;
}) {
  const [posts, setPosts] = useState((triggerSetting<string[]>(data, "postIds") ?? []).join("\n"));
  const replyText = triggerSetting<string>(data, "replyText") ?? "";
  const hasKeywords = triggerKeywords(data).length > 0;

  return (
    <>
      <Field
        label="Only on these posts (optional)"
        hint="One post ID per line. Leave empty for all posts."
      >
        <textarea
          value={posts}
          rows={2}
          onChange={(e) => {
            setPosts(e.target.value);
            set({ postIds: e.target.value.split(/[\s,]+/).filter(Boolean) });
          }}
          placeholder="17912345678901234"
          className={cn(inputClass, "resize-y")}
        />
      </Field>
      <Field
        label="Public reply (optional)"
        hint="Posted under the comment. Write one version per line; one is picked at random, so your replies don't all look the same."
      >
        <textarea
          value={replyText}
          rows={3}
          onChange={(e) => set({ replyText: e.target.value })}
          placeholder={"Sent you a DM!\nCheck your inbox, {{commenter_name}}"}
          className={cn(inputClass, "resize-y")}
        />
        <VariablePicker
          variables={["commenter_name", "comment_text"]}
          onInsert={(v) => set({ replyText: `${replyText}{{${v}}}` })}
        />
      </Field>
      <Toggle
        checked={data.alsoMatchInDms === true}
        onChange={(checked) => set({ alsoMatchInDms: checked })}
        disabled={!hasKeywords}
        label="Also match in DMs"
        description={
          hasKeywords
            ? "Also run this flow when someone sends a keyword as a direct message. There is no comment then, so public replies are skipped and comment variables are empty."
            : "Add at least one keyword to use this."
        }
      />
    </>
  );
}

function RefLink({
  code,
  onChange,
  channel,
}: {
  code: string;
  onChange: (code: string) => void;
  channel?: { platform?: string; username?: string | null };
}) {
  const [copied, setCopied] = useState(false);
  const host = channel?.platform === "facebook" ? "m.me" : "ig.me/m";
  const supported =
    !channel || channel.platform === "instagram" || channel.platform === "facebook";
  const username = channel?.username?.replace(/^@/, "");
  const link = `https://${host}/${username || "<username>"}?ref=${encodeURIComponent(code || "code")}`;

  return (
    <Field
      label="Ref code"
      hint={
        supported
          ? "Use a different code for each ad, bio link or QR code to start a different flow."
          : "Links with a ref code only work for Instagram and Facebook accounts."
      }
    >
      <input
        type="text"
        value={code}
        onChange={(e) => onChange(e.target.value.replace(/\s+/g, "-"))}
        placeholder="e.g. summer-sale"
        className={inputClass}
      />
      {supported && (
        <div className="mt-2 flex items-center gap-2 rounded-lg border border-border bg-muted p-2">
          <code className="flex-1 break-all text-[11px] text-foreground">{link}</code>
          <button
            type="button"
            aria-label="Copy link"
            disabled={!code || !username}
            onClick={async () => {
              await navigator.clipboard.writeText(link);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
            className="rounded p-1 text-muted-foreground hover:bg-accent disabled:opacity-40"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
    </Field>
  );
}
