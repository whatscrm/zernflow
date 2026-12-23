import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/server";
import { buildDesiredTriggers, isBuilderTrigger } from "@/lib/flow-triggers";
import { validateFlow } from "@/lib/flow-engine/graph";

type Params = { params: Promise<{ flowId: string }> };

/** POST: makes the saved draft live. */
export async function POST(_request: NextRequest, { params }: Params) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace, userId } = ctx;

  const { data: flow } = await supabase
    .from("flows")
    .select("*")
    .eq("id", flowId)
    .eq("workspace_id", workspace.id)
    .maybeSingle();
  if (!flow) return apiError("Flow not found", 404);

  const { data: rows, error: triggersError } = await supabase
    .from("triggers")
    .select("id, channel_id, config")
    .eq("flow_id", flowId);
  if (triggersError) return apiError(triggersError.message, 500);
  // Rules made on the Growth page have no trigger node; publishing leaves them alone.
  const outdated = (rows ?? []).filter(isBuilderTrigger);
  const hasOtherTriggers = (rows ?? []).length > outdated.length;

  const nodes = Array.isArray(flow.nodes) ? (flow.nodes as Array<Record<string, unknown>>) : [];
  const problems = validateFlow(flow.nodes, flow.edges).filter(
    (p) => !(hasOtherTriggers && !p.nodeId)
  );
  if (problems.length > 0) {
    return apiError("Fix these problems before publishing", 422, { problems });
  }

  const desired = buildDesiredTriggers(nodes, flowId);
  const channelIds = [...new Set(desired.flatMap((t) => (t.channel_id ? [t.channel_id] : [])))];
  if (channelIds.length > 0) {
    const { data: channels } = await supabase
      .from("channels")
      .select("id")
      .eq("workspace_id", workspace.id)
      .in("id", channelIds);
    if ((channels ?? []).length < channelIds.length) {
      return apiError("A trigger uses an account that is no longer connected", 422);
    }
  }

  // The snapshot goes first: the engine runs the version flows.version points at.
  const { data: latest } = await supabase
    .from("flow_versions")
    .select("version")
    .eq("flow_id", flowId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  const version = Math.max(flow.version, latest?.version ?? 0) + 1;
  const { error: snapshotError } = await supabase.from("flow_versions").insert({
    flow_id: flowId,
    version,
    nodes: flow.nodes,
    edges: flow.edges,
    viewport: flow.viewport,
    name: flow.name,
    published_by: userId,
  });
  if (snapshotError) return apiError(`Could not publish: ${snapshotError.message}`, 500);

  // New triggers in, then old ones out, so a failure never leaves the flow deaf.
  if (desired.length > 0) {
    const { error } = await supabase.from("triggers").insert(desired);
    if (error) return apiError(`Could not publish the triggers: ${error.message}`, 500);
  }
  if (outdated.length > 0) {
    const { error } = await supabase
      .from("triggers")
      .delete()
      .in("id", outdated.map((t) => t.id));
    if (error) return apiError(`Could not replace the old triggers: ${error.message}`, 500);
  }

  const { data: published, error } = await supabase
    .from("flows")
    .update({ status: "published", published_at: new Date().toISOString(), version })
    .eq("id", flowId)
    .select("*")
    .single();
  if (error) return apiError(`Could not publish: ${error.message}`, 500);
  return NextResponse.json(published);
}

/** DELETE: takes the flow offline and ends the runs that are in progress. */
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { flowId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { data: flow, error } = await ctx.supabase
    .from("flows")
    .update({ status: "draft" })
    .eq("id", flowId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id, status")
    .maybeSingle();
  if (error) return apiError(error.message, 500);
  if (!flow) return apiError("Flow not found", 404);

  const service = await createServiceClient();
  await service
    .from("flow_sessions")
    .update({ status: "cancelled", waiting_for_input: false })
    .eq("flow_id", flowId)
    .eq("status", "active");
  return NextResponse.json(flow);
}
