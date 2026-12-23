"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Edge, Node } from "@xyflow/react";
import {
  AlertCircle,
  ChevronDown,
  ExternalLink,
  FlaskConical,
  Play,
  RotateCcw,
  Send,
  TimerOff,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PLATFORM_LABELS } from "@/lib/platforms";
import type { Platform } from "@/lib/types/database";
import {
  DEFAULT_PERSON,
  formatDuration,
  newSimulation,
  simulateInput,
  simulateNoReply,
  waitingTimeout,
  type SimulatedOption,
  type SimulatedPerson,
  type SimulationInput,
  type SimulationStep,
} from "@/lib/flow-engine/simulator";

interface TestPanelProps {
  nodes: Node[];
  edges: Edge[];
  onClose: () => void;
  onHighlightNode: (nodeId: string) => void;
}

type InputKind = SimulationInput["kind"];

const INPUT_KINDS: Array<{ value: InputKind; label: string; placeholder?: string }> = [
  { value: "message", label: "Sends a DM", placeholder: "Type a message..." },
  { value: "comment", label: "Comments on a post", placeholder: "Type a comment..." },
  { value: "story_reply", label: "Replies to a story", placeholder: "Type a reply..." },
  { value: "story_mention", label: "Mentions you in a story" },
  { value: "ref_link", label: "Opens your link", placeholder: "Ref code" },
  { value: "button", label: "Taps a button (payload)", placeholder: "Payload" },
];

const KIND_BY_TRIGGER: Record<string, InputKind> = {
  comment_keyword: "comment",
  story_reply: "story_reply",
  story_mention: "story_mention",
  ref_link: "ref_link",
  postback: "button",
  quick_reply: "button",
};

const VIA_LABELS = {
  dm: null,
  private_reply: "Private reply to the comment",
  public_reply: "Public reply under the post",
};

const fieldClasses =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary";

/** Starts on the kind of contact this flow's trigger listens for. */
function initialKind(nodes: Node[]): InputKind {
  const trigger = nodes.find((n) => n.type === "trigger");
  return KIND_BY_TRIGGER[(trigger?.data as { triggerType?: string })?.triggerType ?? ""] ?? "message";
}

export function TestPanel({ nodes, edges, onClose, onHighlightNode }: TestPanelProps) {
  const flow = useMemo(() => ({ nodes, edges }), [nodes, edges]);
  const [person, setPerson] = useState<SimulatedPerson>(DEFAULT_PERSON);
  const [tagsText, setTagsText] = useState("");
  const [showPerson, setShowPerson] = useState(false);
  const [sim, setSim] = useState(() => newSimulation());
  const [kind, setKind] = useState<InputKind>(() => initialKind(nodes));
  const [text, setText] = useState("");
  const [postId, setPostId] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [sim]);

  const kindInfo = INPUT_KINDS.find((k) => k.value === kind)!;
  const needsText = !!kindInfo.placeholder;
  const waiting = sim.status === "waiting";
  const timeout = waiting ? waitingTimeout(flow, sim) : 0;

  /** A different person means a new conversation. */
  function changePerson(change: Partial<SimulatedPerson>) {
    const next = { ...person, ...change };
    setPerson(next);
    setSim(newSimulation(next));
  }

  function act(input: SimulationInput) {
    setSim((current) => simulateInput(flow, current, input));
  }

  function submit() {
    const value = text.trim();
    if (needsText && !value) return;
    switch (kind) {
      case "message":
      case "story_reply":
        act({ kind, text: value });
        break;
      case "comment":
        act({ kind, text: value, postId: postId.trim() || undefined });
        break;
      case "story_mention":
        act({ kind });
        break;
      case "ref_link":
        act({ kind, ref: value });
        break;
      case "button":
        act({ kind, payload: value });
        break;
    }
    setText("");
    // Whatever started it, the conversation goes on in DMs.
    setKind("message");
  }

  function restart() {
    setSim(newSimulation(person));
    setKind(initialKind(nodes));
    setText("");
  }

  return (
    <div className="flex w-80 flex-col border-l border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Play className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">Test Flow</h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={restart}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            aria-label="Start over"
            title="Start over"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="border-b border-border">
        <button
          onClick={() => setShowPerson((v) => !v)}
          aria-expanded={showPerson}
          className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Test person: {person.name || "no name"}
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showPerson && "rotate-180")} />
        </button>
        {showPerson && (
          <div className="space-y-3 px-4 pb-4">
            <Field label="Name">
              <input
                type="text"
                value={person.name}
                onChange={(e) => changePerson({ name: e.target.value })}
                className={fieldClasses}
              />
            </Field>
            <Field label="Tags (comma-separated)">
              <input
                type="text"
                value={tagsText}
                onChange={(e) => {
                  setTagsText(e.target.value);
                  changePerson({
                    tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean),
                  });
                }}
                placeholder="vip, premium"
                className={fieldClasses}
              />
            </Field>
            <Field label="Platform">
              <select
                value={person.platform}
                onChange={(e) => changePerson({ platform: e.target.value as Platform })}
                className={fieldClasses}
              >
                {Object.entries(PLATFORM_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="space-y-1.5">
              <Toggle
                label="Writes for the first time"
                checked={person.isNew}
                onChange={(isNew) => changePerson({ isNew })}
              />
              <Toggle
                label="Follows you"
                checked={person.isFollower === true}
                onChange={(isFollower) => changePerson({ isFollower })}
              />
              <Toggle
                label="Within business hours"
                checked={person.withinBusinessHours}
                onChange={(withinBusinessHours) => changePerson({ withinBusinessHours })}
              />
              <Toggle
                label="The AI doesn't know the answer"
                checked={person.aiHandsOff}
                onChange={(aiHandsOff) => changePerson({ aiHandsOff })}
              />
            </div>
            <p className="text-[11px] text-muted-foreground/70">Changing this starts the test over.</p>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        {sim.steps.length === 0 && (
          <div className="py-8 text-center">
            <Play className="mx-auto h-8 w-8 text-muted-foreground/50" />
            <p className="mt-2 text-sm text-muted-foreground">Write as a customer would</p>
            <p className="mt-1 text-xs text-muted-foreground/70">
              You&apos;ll see what they would get. Nothing is really sent, and AI and HTTP steps are
              only simulated. Rules from other flows, Growth and Settings are not included.
            </p>
          </div>
        )}
        {sim.steps.map((step, i) => (
          <Step
            key={i}
            step={step}
            onSelect={step.nodeId ? () => onHighlightNode(step.nodeId!) : undefined}
            onTap={(option) => act({ kind: "button", payload: option.payload!, title: option.title })}
          />
        ))}
        {waiting && (
          <div className="rounded-lg border border-dashed border-border p-3 text-center">
            <p className="text-xs text-muted-foreground">
              Waiting for a reply{timeout ? `, up to ${formatDuration(timeout)}` : ""}
            </p>
            <button
              onClick={() => setSim((current) => simulateNoReply(flow, current))}
              className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            >
              <TimerOff className="h-3 w-3" />
              No reply
            </button>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-2 border-t border-border p-4"
      >
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as InputKind)}
          aria-label="What the person does"
          className={cn(fieldClasses, "py-1.5 text-xs")}
        >
          {INPUT_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        {kind === "comment" && (
          <input
            type="text"
            value={postId}
            onChange={(e) => setPostId(e.target.value)}
            placeholder="Post ID (optional)"
            aria-label="Post ID"
            className={cn(fieldClasses, "py-1.5 text-xs")}
          />
        )}
        <div className="flex gap-2">
          {needsText && (
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={kindInfo.placeholder}
              aria-label={kindInfo.label}
              className={cn(fieldClasses, "min-w-0 flex-1")}
            />
          )}
          <button
            type="submit"
            disabled={needsText && !text.trim()}
            className={cn(
              "inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition-opacity",
              !needsText && "w-full"
            )}
            aria-label="Send"
          >
            <Send className="h-4 w-4" />
            {!needsText && "Try it"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Step({
  step,
  onSelect,
  onTap,
}: {
  step: SimulationStep;
  onSelect?: () => void;
  onTap: (option: SimulatedOption) => void;
}) {
  const selectable = onSelect && "cursor-pointer";

  if (step.kind === "customer") {
    return (
      <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-xs text-primary-foreground">
        {step.text}
      </div>
    );
  }

  if (step.kind === "problem") {
    return (
      <div
        onClick={onSelect}
        className={cn(
          "flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2 dark:border-red-900 dark:bg-red-950",
          selectable
        )}
      >
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
        <p className="text-xs text-red-700 dark:text-red-400">{step.text}</p>
      </div>
    );
  }

  if (step.kind === "event") {
    return (
      <div onClick={onSelect} className={cn("px-2 py-0.5 text-center", selectable)}>
        <p className="text-[11px] font-medium text-muted-foreground">
          {step.label}
          {step.simulated && <SimulatedBadge />}
        </p>
        {step.detail && (
          <p className="break-words text-[11px] text-muted-foreground/70">{step.detail}</p>
        )}
      </div>
    );
  }

  const via = VIA_LABELS[step.via];
  return (
    <div className="max-w-[85%] space-y-1">
      {(via || step.simulated) && (
        <p className="text-[10px] font-medium text-muted-foreground">
          {via}
          {step.simulated && <SimulatedBadge />}
        </p>
      )}
      <div
        onClick={onSelect}
        className={cn("space-y-1.5 rounded-2xl rounded-bl-sm bg-muted px-3 py-2 text-xs", selectable)}
      >
        {step.text && <p className="whitespace-pre-wrap break-words">{step.text}</p>}
        {step.media && (
          <p className="break-all text-muted-foreground">
            [{step.media.type}] {step.media.url}
          </p>
        )}
        {step.cards?.map((card, i) => (
          <div key={i} className="rounded-md border border-border bg-card p-2">
            <p className="font-medium">{card.title}</p>
            {card.subtitle && <p className="text-muted-foreground">{card.subtitle}</p>}
          </div>
        ))}
      </div>
      {step.options.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {step.options.map((option, i) => (
            <button
              key={i}
              onClick={() => onTap(option)}
              disabled={!option.payload}
              title={
                option.isLink
                  ? `Opens ${option.url || "nothing: no link set"}`
                  : option.payload
                    ? undefined
                    : "Not connected: a tap does nothing in this flow"
              }
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium enabled:hover:border-primary enabled:hover:text-primary disabled:text-muted-foreground transition-colors"
            >
              {option.title || "(no title)"}
              {option.isLink && <ExternalLink className="h-2.5 w-2.5" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SimulatedBadge() {
  return (
    <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-400">
      <FlaskConical className="h-2.5 w-2.5" />
      Simulated
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
