import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { segmentProblem } from "@/lib/segments";

export async function GET() {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { data: broadcasts, error } = await ctx.supabase
    .from("broadcasts")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .order("created_at", { ascending: false });
  if (error) return apiError(error.message, 500);
  return NextResponse.json(broadcasts);
}

/** Creates a draft, or a scheduled broadcast when scheduledFor is given. */
export async function POST(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const body = await readJson(request);

  const problem = segmentProblem(body.segmentFilter);
  if (problem) return apiError(problem);
  const at = body.scheduledFor ? new Date(body.scheduledFor) : null;
  if (at && Number.isNaN(at.getTime())) return apiError("scheduledFor is not a valid date");
  if (at && at.getTime() < Date.now()) return apiError("The planned time is in the past");
  if (at && !body.messageContent?.text?.trim()) return apiError("Write a message first");

  const { data: broadcast, error } = await ctx.supabase
    .from("broadcasts")
    .insert({
      workspace_id: ctx.workspace.id,
      name: body.name || "Untitled Broadcast",
      message_content: body.messageContent || {},
      segment_filter: body.segmentFilter || null,
      scheduled_for: at?.toISOString() ?? null,
      status: at ? "scheduled" : "draft",
    })
    .select("*")
    .single();
  if (error) return apiError(error.message, 500);
  return NextResponse.json(broadcast, { status: 201 });
}
