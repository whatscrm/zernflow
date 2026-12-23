import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

/** POST: copies an old version into the draft. What is live stays live until Publish. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ flowId: string; versionId: string }> }
) {
  const { flowId, versionId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace } = ctx;

  const { data: version } = await supabase
    .from("flow_versions")
    .select("nodes, edges, viewport, flows!inner(workspace_id)")
    .eq("id", versionId)
    .eq("flow_id", flowId)
    .eq("flows.workspace_id", workspace.id)
    .maybeSingle();
  if (!version) return apiError("Version not found", 404);

  const { nodes, edges, viewport } = version;
  const { error } = await supabase
    .from("flows")
    .update({ nodes, edges, viewport })
    .eq("id", flowId)
    .eq("workspace_id", workspace.id);
  if (error) return apiError(error.message, 500);
  return NextResponse.json({ nodes, edges, viewport });
}
