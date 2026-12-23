import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";

export async function GET() {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { data: flows, error } = await ctx.supabase
    .from("flows")
    .select("id, name, description, status, version, published_at, created_at, updated_at")
    .eq("workspace_id", ctx.workspace.id)
    .order("updated_at", { ascending: false });
  if (error) return apiError(error.message, 500);
  return NextResponse.json(flows);
}

export async function POST(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const body = await readJson(request);
  const { data: flow, error } = await ctx.supabase
    .from("flows")
    .insert({
      workspace_id: ctx.workspace.id,
      name: body.name || "Untitled Flow",
      description: body.description || null,
      nodes: body.nodes || [],
      edges: body.edges || [],
    })
    .select("id, name, status")
    .single();
  if (error) return apiError(error.message, 500);
  return NextResponse.json(flow, { status: 201 });
}
