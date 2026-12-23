"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { triggerKeywords } from "../panels/trigger-data";

const triggerLabels: Record<string, string> = {
  keyword: "Keyword",
  postback: "Button Click",
  quick_reply: "Quick Reply",
  welcome: "Welcome Message",
  default: "Default Reply",
  comment_keyword: "Comment",
  story_reply: "Story Reply",
  story_mention: "Story Mention",
  ref_link: "Link (ref)",
};

export function TriggerNode({ data, selected }: NodeProps) {
  const nodeData = data as { label?: string; triggerType?: string; alsoMatchInDms?: boolean; anyComment?: boolean; ref?: string };
  const triggerType = nodeData.triggerType || "keyword";
  const label = nodeData.label || triggerLabels[triggerType] || "Trigger";
  const usesKeywords =
    triggerType === "keyword" ||
    triggerType === "story_reply" ||
    (triggerType === "comment_keyword" && !nodeData.anyComment);
  const keywords = usesKeywords ? triggerKeywords(data) : [];
  const detail =
    triggerType === "comment_keyword" && nodeData.anyComment
      ? "Any comment"
      : triggerType === "ref_link" && nodeData.ref
        ? `ref=${nodeData.ref}`
        : triggerLabels[triggerType] || triggerType;

  return (
    <div
      className={cn(
        "w-56 rounded-lg border bg-card shadow-sm transition-shadow",
        selected ? "border-emerald-500 shadow-md" : "border-border"
      )}
    >
      <div className="flex items-center gap-2 rounded-t-lg bg-emerald-500 px-3 py-2 text-white">
        <Zap className="h-3.5 w-3.5" />
        <span className="text-xs font-semibold">Trigger</span>
      </div>
      <div className="p-3">
        <div className="flex items-center gap-1.5">
          <p className="text-sm font-medium">{label}</p>
          {triggerType === "comment_keyword" && nodeData.alsoMatchInDms === true && (
            <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              Also in DMs
            </span>
          )}
        </div>
        {keywords.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            Keywords:{" "}
            {keywords
              .slice(0, 3)
              .map((k) => k.value)
              .join(", ")}
            {keywords.length > 3 && ` +${keywords.length - 3} more`}
          </p>
        )}
        {keywords.length === 0 && triggerType !== "keyword" && (
          <p className="mt-1 text-xs text-muted-foreground">
            {detail}
          </p>
        )}
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-3 !w-3 !border-2 !border-emerald-500 !bg-white"
      />
    </div>
  );
}
