import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";

/** POST: stops a planned or running broadcast. Messages already sent stay sent. */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ broadcastId: string }> }
) {
  const { broadcastId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  // Queued jobs check the status right before sending.
  const { data, error } = await ctx.supabase
    .from("broadcasts")
    .update({ status: "cancelled" })
    .eq("id", broadcastId)
    .eq("workspace_id", ctx.workspace.id)
    .in("status", ["scheduled", "sending"])
    .select("*")
    .maybeSingle();
  if (error) return apiError(error.message, 500);
  if (!data) return apiError("This broadcast is not running", 409);
  return NextResponse.json(data);
}
