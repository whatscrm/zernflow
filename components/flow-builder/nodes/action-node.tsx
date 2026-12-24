"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import {
  Tag,
  FileText,
  Globe,
  ArrowRightLeft,
  UserCheck,
  UserPlus,
  Bell,
  BellOff,
  Shuffle,
  Hourglass,
  Cog,
  HelpCircle,
  ListOrdered,
  MessageCircle,
  Send,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { slugify } from "@/lib/flow-engine/graph";
import { realType, splitPaths } from "../graph-utils";
import { BranchRow, useHandleRefresh } from "./branch-row";

const actionConfig: Record<string, { icon: typeof Cog; label: string }> = {
  addTag: { icon: Tag, label: "Add Tag" },
  removeTag: { icon: Tag, label: "Remove Tag" },
  setCustomField: { icon: FileText, label: "Set Field" },
  askQuestion: { icon: HelpCircle, label: "Ask Question" },
  httpRequest: { icon: Globe, label: "HTTP Request" },
  goToFlow: { icon: ArrowRightLeft, label: "Go To Flow" },
  humanTakeover: { icon: UserCheck, label: "Human Takeover" },
  sendToCrm: { icon: UserPlus, label: "Send to CRM" },
  subscribe: { icon: Bell, label: "Subscribe" },
  unsubscribe: { icon: BellOff, label: "Unsubscribe" },
  commentReply: { icon: MessageCircle, label: "Comment Reply" },
  privateReply: { icon: Send, label: "Private Reply" },
  abSplit: { icon: Shuffle, label: "A/B Split" },
  smartDelay: { icon: Hourglass, label: "Smart Delay" },
  enrollSequence: { icon: ListOrdered, label: "Enroll in Sequence" },
};

/** Types drawn by ActionNode when a flow stores them directly instead of as "action". */
export const ACTION_TYPES = Object.keys(actionConfig);

export const actionInfo = (type: string) => actionConfig[type] ?? { icon: Cog, label: "Action" };

function getSummary(type: string, data: Record<string, any>): string | null {
  switch (type) {
    case "addTag":
      return data.tagName ? `Add "${data.tagName}"` : null;
    case "removeTag":
      return data.tagName ? `Remove "${data.tagName}"` : null;
    case "setCustomField":
      return data.fieldSlug ? `${data.fieldSlug} = ${data.value || "(empty)"}` : null;
    case "askQuestion":
      return data.question
        ? `${data.question}${data.saveTo ? ` → ${slugify(data.saveTo)}` : ""}`
        : null;
    case "httpRequest":
      return data.url ? `${data.method || "GET"} ${data.url}` : null;
    case "goToFlow":
      return data.flowId ? data.flowName || "Flow selected" : null;
    case "enrollSequence":
      return data.sequenceId ? data.sequenceName || "Sequence selected" : null;
    case "humanTakeover":
      return data.message || "Hand off to agent";
    case "sendToCrm":
      return data.note || "Send contact as a lead";
    case "subscribe":
      return "Subscribe contact";
    case "unsubscribe":
      return "Unsubscribe contact";
    case "commentReply":
    case "privateReply":
      return data.text?.trim() || null;
    case "abSplit":
      return "Splits contacts at random";
    case "smartDelay":
      return Number(data.timeout) > 0
        ? `Wait for a reply, up to ${data.timeout} ${data.timeoutUnit || "hours"}`
        : "Wait for a reply";
    default:
      return null;
  }
}

const handleClass = "!h-3 !w-3 !border-2 !border-gray-400 !bg-white";

export function ActionNode({ id, type, data, selected }: NodeProps) {
  const actionType = realType({ type, data });
  const config = actionInfo(actionType);
  const Icon = config.icon;
  const summary = getSummary(actionType, data);
  const paths = actionType === "abSplit" ? splitPaths(data) : [];
  const waits = actionType === "smartDelay" || actionType === "askQuestion";
  useHandleRefresh(id, String(paths.length));

  return (
    <div
      className={cn(
        "w-56 rounded-lg border bg-card shadow-sm transition-shadow",
        selected ? "border-gray-400 shadow-md" : "border-border"
      )}
    >
      <Handle type="target" position={Position.Top} className={handleClass} />
      {/* First in the DOM: connections saved without a handle attach to the first one. */}
      {paths.length === 0 && (
        <Handle type="source" position={Position.Bottom} className={handleClass} />
      )}
      <div className="flex items-center gap-2 rounded-t-lg bg-gray-500 px-3 py-2 text-white">
        <Icon className="h-3.5 w-3.5" />
        <span className="text-xs font-semibold">{config.label}</span>
      </div>
      <div className="p-3">
        <p className="text-sm font-medium">{(data.label as string) || config.label}</p>
        {summary ? (
          <p className="mt-1 truncate text-xs text-muted-foreground">{summary}</p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground italic">Not configured</p>
        )}
      </div>
      {paths.map((path, i) => (
        <BranchRow
          key={i}
          id={`split-${i}`}
          label={`${path.name || `Path ${i + 1}`}: ${path.weight}%`}
          className="text-muted-foreground"
          handleClassName="!border-gray-400"
        />
      ))}
      {waits && (
        <>
          <BranchRow
            id="no_reply"
            label={actionType === "askQuestion" ? "No (valid) answer" : "No reply in time"}
            className="text-red-500"
            handleClassName="!border-red-500"
          />
          <p className="border-t border-border px-3 pb-2 pt-1.5 text-center text-[10px] text-emerald-600">
            {actionType === "askQuestion" ? "Answered" : "Replied"}
          </p>
        </>
      )}
    </div>
  );
}
