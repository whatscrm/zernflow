"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** The flow being edited. Its workspace decides which rows the pickers offer. */
export const FlowContext = createContext<{ flowId: string; workspaceId: string }>({
  flowId: "",
  workspaceId: "",
});

const COLUMNS = {
  tags: "id, name",
  custom_field_definitions: "id, name, slug",
  sequences: "id, name, status",
  flows: "id, name, status",
  channels: "id, platform, username, display_name",
} as const;

export interface BuilderRow {
  id: string;
  name?: string;
  slug?: string;
  status?: string;
  platform?: string;
  username?: string | null;
  display_name?: string | null;
}

/** Rows of this flow's workspace only; people can belong to several workspaces. */
export function useBuilderRows(table: keyof typeof COLUMNS) {
  const { workspaceId } = useContext(FlowContext);
  const [state, setState] = useState<{ rows: BuilderRow[]; loading: boolean; error: boolean }>({
    rows: [],
    loading: true,
    error: false,
  });

  useEffect(() => {
    let current = true;
    createClient()
      .from(table)
      .select(COLUMNS[table])
      .eq("workspace_id", workspaceId)
      .order(table === "channels" ? "created_at" : "name")
      .then(({ data, error }) => {
        if (!current) return;
        setState({
          rows: (data ?? []) as unknown as BuilderRow[],
          loading: false,
          error: !!error,
        });
      });
    return () => {
      current = false;
    };
  }, [table, workspaceId]);

  return state;
}
