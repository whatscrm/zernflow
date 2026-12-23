"use client";

import { useEffect } from "react";
import { Handle, Position, useUpdateNodeInternals } from "@xyflow/react";
import { cn } from "@/lib/utils";

/** The canvas measures handles once; nodes whose handles come and go must ask for a new look. */
export function useHandleRefresh(nodeId: string, handles: string) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(nodeId);
  }, [nodeId, handles, updateNodeInternals]);
}

/** One labelled branch with its connection point on the right edge of the node. */
export function BranchRow({
  id,
  label,
  className,
  handleClassName,
}: {
  id: string;
  label: string;
  className?: string;
  handleClassName: string;
}) {
  return (
    <div className="relative border-t border-border px-3 py-1.5">
      <p className={cn("truncate text-right text-[10px] font-medium", className)} title={label}>
        {label}
      </p>
      <Handle
        type="source"
        position={Position.Right}
        id={id}
        className={cn("!h-3 !w-3 !border-2 !bg-white", handleClassName)}
      />
    </div>
  );
}
