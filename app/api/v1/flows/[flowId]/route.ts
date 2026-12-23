import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";

type Params = { params: Promise<{ flowId: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { data: flow } = await ctx.supabase
    .from("flows")
    .select("*, triggers(*)")
    .eq("id", flowId)
    .eq("workspace_id", ctx.workspace.id)
    .single();
  if (!flow) return apiError("Flow not found", 404);
  return NextResponse.json(flow);
}

/** Saves the draft. What is live only changes with /publish. */
export async function PUT(request: NextRequest, { params }: Params) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const body = await readJson(request);
  const update = Object.fromEntries(
    ["name", "description", "nodes", "edges", "viewport"]
      .filter((key) => body[key] !== undefined)
      .map((key) => [key, body[key]])
  );
  const { data: flow, error } = await ctx.supabase
    .from("flows")
    .update(update)
    .eq("id", flowId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id, name, status, updated_at")
    .maybeSingle();
  if (error) return apiError(error.message, 500);
  if (!flow) return apiError("Flow not found", 404);
  return NextResponse.json(flow);
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { error } = await ctx.supabase
    .from("flows")
    .delete()
    .eq("id", flowId)
    .eq("workspace_id", ctx.workspace.id);
  if (error) return apiError(error.message, 500);
  return NextResponse.json({ ok: true });
}
