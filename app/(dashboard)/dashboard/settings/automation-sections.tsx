"use client";

import { useEffect, useState } from "react";
import { AlertCircle, BookOpen, Bot, Clock, MessageSquareText, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { BusinessHours } from "@/lib/automation-state";

const inputClass =
  "rounded-lg border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";

function Heading({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ElementType;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">{title}</h2>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{children}</p>
    </>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full transition-colors",
        checked ? "bg-primary" : "bg-muted-foreground/30"
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform",
          checked && "translate-x-5"
        )}
      />
    </button>
  );
}

const PAUSE_OPTIONS = [
  { hours: 1, label: "1 hour" },
  { hours: 12, label: "12 hours" },
  { hours: 24, label: "24 hours" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
  { hours: 0, label: "until I resume it" },
];

export function AutomationSection({
  enabled,
  onEnabledChange,
  pauseHours,
  onPauseHoursChange,
  schedulerLastRun,
}: {
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  pauseHours: number;
  onPauseHoursChange: (value: number) => void;
  schedulerLastRun: string | null;
}) {
  const [schedulerOk, setSchedulerOk] = useState(true);
  useEffect(() => {
    // Compared in the browser: "now" differs between server and client render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSchedulerOk(
      !!schedulerLastRun && Date.now() - new Date(schedulerLastRun).getTime() < 15 * 60_000
    );
  }, [schedulerLastRun]);

  return (
    <section>
      <Heading icon={Bot} title="Automation">
        Controls every automatic message: flows, AI replies, sequences and broadcasts.
      </Heading>
      <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-border px-4 py-3">
        <div>
          <p className="text-sm font-medium">
            {enabled ? "Automation is on" : "Automation is off"}
          </p>
          <p className="text-xs text-muted-foreground">
            Turn this off to stop all automatic messages. You can still reply from the inbox.
          </p>
        </div>
        <Toggle checked={enabled} onChange={onEnabledChange} label="Automation" />
      </div>
      <label className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        After someone on the team replies, keep the bot quiet for
        <select
          value={pauseHours}
          onChange={(e) => onPauseHoursChange(Number(e.target.value))}
          className={inputClass}
        >
          {!PAUSE_OPTIONS.some((o) => o.hours === pauseHours) && (
            <option value={pauseHours}>{pauseHours} hours</option>
          )}
          {PAUSE_OPTIONS.map((o) => (
            <option key={o.hours} value={o.hours}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {!schedulerOk && (
        <div className="mt-4 flex gap-2 rounded-lg border border-yellow-300 bg-yellow-50 px-4 py-3 text-xs text-yellow-800 dark:border-yellow-900/50 dark:bg-yellow-900/20 dark:text-yellow-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <p>
            {schedulerLastRun
              ? `The scheduler last ran on ${new Date(schedulerLastRun).toLocaleString()}.`
              : "The scheduler has never run."}{" "}
            Until it does, delays, no-reply timers, sequences and broadcasts do not go out. Set it
            up by running supabase/cron.sql in the Supabase SQL editor.
          </p>
        </div>
      )}
    </section>
  );
}

export function KnowledgeSection({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <section>
      <Heading icon={BookOpen} title="Business Facts for AI">
        What the AI may tell customers: prices, shipping, returns, opening hours, links. It is told
        to use only these facts and to pass anything else to a person.
      </Heading>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={8}
        aria-label="Business facts"
        placeholder={
          "Shipping: 3 to 5 working days, free over $50.\nReturns: within 30 days, unworn.\nSize guide: https://..."
        }
        className={cn(inputClass, "mt-4 w-full")}
      />
    </section>
  );
}

export interface SavedReply {
  title: string;
  text: string;
}

export function SavedRepliesSection({
  value,
  onChange,
}: {
  value: SavedReply[];
  onChange: (value: SavedReply[]) => void;
}) {
  const update = (index: number, change: Partial<SavedReply>) =>
    onChange(value.map((r, i) => (i === index ? { ...r, ...change } : r)));

  return (
    <section>
      <Heading icon={MessageSquareText} title="Saved Replies">
        Ready-made answers to pick in the inbox. {"{{first_name}}"} becomes the contact&apos;s name.
      </Heading>
      <div className="mt-4 space-y-3">
        {value.map((reply, i) => (
          <div key={i} className="flex gap-2">
            <div className="flex-1 space-y-2">
              <input
                value={reply.title}
                onChange={(e) => update(i, { title: e.target.value })}
                placeholder="Title"
                aria-label="Saved reply title"
                className={cn(inputClass, "w-full")}
              />
              <textarea
                value={reply.text}
                onChange={(e) => update(i, { text: e.target.value })}
                rows={2}
                placeholder="Text"
                aria-label="Saved reply text"
                className={cn(inputClass, "w-full")}
              />
            </div>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              aria-label="Remove saved reply"
              className="self-start rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange([...value, { title: "", text: "" }])}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted"
        >
          <Plus className="h-3.5 w-3.5" />
          Add reply
        </button>
      </div>
    </section>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function BusinessHoursSection({
  value,
  onChange,
}: {
  value: BusinessHours | null;
  onChange: (value: BusinessHours | null) => void;
}) {
  const zones =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return (
    <section>
      <div className="flex items-start justify-between gap-4">
        <div>
          <Heading icon={Clock} title="Business Hours">
            Used by the &quot;Business hours&quot; condition in flows, for example for an
            out-of-hours reply.
          </Heading>
        </div>
        <Toggle
          checked={!!value}
          label="Business hours"
          onChange={(on) =>
            onChange(
              on
                ? {
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                    start: "09:00",
                    end: "18:00",
                    days: [1, 2, 3, 4, 5],
                  }
                : null
            )
          }
        />
      </div>
      {value && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            {DAYS.map((label, i) => {
              const on = value.days.includes(i + 1);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    onChange({
                      ...value,
                      days: on
                        ? value.days.filter((d) => d !== i + 1)
                        : [...value.days, i + 1].sort(),
                    })
                  }
                  className={cn(
                    "rounded-lg border px-3 py-1.5 text-xs font-medium",
                    on
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-input text-muted-foreground hover:bg-muted"
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input
              type="time"
              value={value.start}
              onChange={(e) => onChange({ ...value, start: e.target.value })}
              aria-label="Opens"
              className={inputClass}
            />
            to
            <input
              type="time"
              value={value.end}
              onChange={(e) => onChange({ ...value, end: e.target.value })}
              aria-label="Closes"
              className={inputClass}
            />
            <select
              value={value.timezone}
              onChange={(e) => onChange({ ...value, timezone: e.target.value })}
              aria-label="Time zone"
              className={cn(inputClass, "min-w-0 flex-1")}
            >
              {!zones.includes(value.timezone) && (
                <option value={value.timezone}>{value.timezone}</option>
              )}
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </section>
  );
}
