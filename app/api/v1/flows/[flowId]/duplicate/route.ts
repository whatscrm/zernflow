import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

/** POST: copies a flow's draft into a new, unpublished flow. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ flowId: string }> }
) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace } = ctx;
  const { data: source } = await supabase
    .from("flows")
    .select("name, description, nodes, edges, viewport")
    .eq("id", flowId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (!source) return apiError("Flow not found", 404);
  const { data: copy, error } = await supabase
    .from("flows")
    .insert({ ...source, name: `${source.name} (copy)`, workspace_id: workspace.id })
    .select("id, name, status")
    .single();
  if (error) return apiError(error.message, 500);
  return NextResponse.json(copy, { status: 201 });
}
