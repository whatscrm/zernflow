import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/server";
import { startBroadcast } from "@/lib/broadcasts";
import type { Json } from "@/lib/types/database";

export const maxDuration = 60;

/** POST { messageContent? }: queues the broadcast for everyone it can reach. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ broadcastId: string }> }
) {
  const { broadcastId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;

  const { messageContent } = await readJson(request);
  if (messageContent) {
    const { error } = await ctx.supabase
      .from("broadcasts")
      .update({ message_content: messageContent as Json })
      .eq("id", broadcastId)
      .eq("workspace_id", ctx.workspace.id)
      .in("status", ["draft", "scheduled"]);
    if (error) return apiError(error.message, 500);
  }

  const result = await startBroadcast(await createServiceClient(), broadcastId, ctx.workspace.id);
  if (!result.ok) return apiError(result.error);
  return NextResponse.json({
    broadcastId,
    totalRecipients: result.recipients,
    unreachable: result.unreachable,
    status: "sending",
  });
}
