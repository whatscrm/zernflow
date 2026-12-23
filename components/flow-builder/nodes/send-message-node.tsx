"use client";

import { Handle, Position, useNodeConnections, type NodeProps } from "@xyflow/react";
import { ExternalLink, MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { listOptions, OPTION_PREFIX } from "@/lib/flow-engine/graph";
import type { MessageItem } from "@/lib/flow-engine/types";
import { BranchRow, useHandleRefresh } from "./branch-row";

export interface SendMessageNodeProps {
  label?: string;
  messages?: MessageItem[];
}

function preview(message: MessageItem | undefined): string | null {
  if (!message) return null;
  if (message.text) return message.text;
  if (message.carousel) return `Carousel with ${message.carousel.elements?.length ?? 0} cards`;
  if (message.mediaUrl || message.imageUrl) {
    const type = message.mediaType || "image";
    return `${type[0].toUpperCase()}${type.slice(1)} message`;
  }
  return null;
}

export function SendMessageNode({ id, data, selected }: NodeProps) {
  const nodeData = data as SendMessageNodeProps;
  const label = nodeData.label || "Send Message";
  const messageCount = nodeData.messages?.length || 0;
  const text = preview(nodeData.messages?.[0]);
  const options = listOptions(nodeData.messages);
  const branches = options.filter((o) => !o.isLink);
  const links = options.filter((o) => o.isLink);
  const hasWiredOption = useNodeConnections({ id, handleType: "source" }).some((c) =>
    c.sourceHandle?.startsWith(OPTION_PREFIX)
  );
  useHandleRefresh(id, branches.map((o) => o.handle).join("|"));

  return (
    <div
      className={cn(
        "w-56 rounded-lg border bg-card shadow-sm transition-shadow",
        selected ? "border-blue-500 shadow-md" : "border-border"
      )}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!h-3 !w-3 !border-2 !border-blue-500 !bg-white"
      />
      {/* First in the DOM: connections saved without a handle attach to the first one. */}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-3 !w-3 !border-2 !border-blue-500 !bg-white"
      />
      <div className="flex items-center gap-2 rounded-t-lg bg-blue-500 px-3 py-2 text-white">
        <MessageSquare className="h-3.5 w-3.5" />
        <span className="text-xs font-semibold">Send Message</span>
      </div>
      <div className="p-3">
        <p className="text-sm font-medium">{label}</p>
        {text ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{text}</p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground italic">No message configured</p>
        )}
        {messageCount > 1 && (
          <span className="mt-2 inline-block rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
            {messageCount} messages
          </span>
        )}
      </div>
      {links.map((o) => (
        <div
          key={o.handle}
          className="flex items-center justify-end gap-1 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground"
        >
          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">{o.title || "Link button"}</span>
        </div>
      ))}
      {branches.map((o) => (
        <BranchRow
          key={o.handle}
          id={o.handle}
          label={o.title || "Unnamed button"}
          className={o.title ? "text-blue-600" : "italic text-muted-foreground"}
          handleClassName="!border-blue-500"
        />
      ))}
      {branches.length > 0 && (
        <p className="border-t border-border px-3 pb-2 pt-1.5 text-center text-[10px] text-muted-foreground">
          {hasWiredOption ? "Any other reply" : "Next step (does not wait)"}
        </p>
      )}
    </div>
  );
}
