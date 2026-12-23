import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ flowId: string }> }
) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { data: versions, error } = await ctx.supabase
    .from("flow_versions")
    .select("id, version, name, published_by, created_at, flows!inner(workspace_id)")
    .eq("flow_id", flowId)
    .eq("flows.workspace_id", ctx.workspace.id)
    .order("version", { ascending: false });
  if (error) return apiError(error.message, 500);
  return NextResponse.json((versions ?? []).map(({ flows: _flow, ...version }) => version));
}
