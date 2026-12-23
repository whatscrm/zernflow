import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { WORKSPACE_COOKIE } from "@/lib/workspace";
import type { Database } from "@/lib/types/database";

type Workspace = Database["public"]["Tables"]["workspaces"]["Row"];

export interface ApiContext {
  supabase: Awaited<ReturnType<typeof createClient>>;
  userId: string;
  workspace: Workspace;
}

export const apiError = (message: string, status = 400, extra: object = {}) =>
  NextResponse.json({ error: message, ...extra }, { status });

/**
 * The signed-in user and the workspace selected in the switcher (same rule as
 * getWorkspace() for pages). Returns the error response to send otherwise.
 */
export async function apiContext(): Promise<ApiContext | NextResponse> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return apiError("Unauthorized", 401);

  const { data, error } = await supabase
    .from("workspace_members")
    .select("workspaces(*)")
    .eq("user_id", user.id)
    .order("created_at");
  if (error) return apiError("Could not load your workspace", 500);

  const workspaces = (data ?? []).flatMap((m) =>
    m.workspaces ? [m.workspaces as unknown as Workspace] : []
  );
  const selected = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  const workspace = workspaces.find((w) => w.id === selected) ?? workspaces[0];
  if (!workspace) return apiError("No workspace", 404);
  return { supabase, userId: user.id, workspace };
}

export const isErrorResponse = (value: unknown): value is NextResponse =>
  value instanceof NextResponse;

/** The JSON object in a request body; an empty or broken body counts as {}. */
export async function readJson(request: Request): Promise<Record<string, any>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}
