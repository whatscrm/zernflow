import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/server";
import { stopActiveSessions } from "@/lib/conversation-control";
import type { Database } from "@/lib/types/database";

type Update = Database["public"]["Tables"]["conversations"]["Update"];

/**
 * PATCH { automation?: "pause" | "resume", hours?, needsHuman?: false, assignedTo?: userId | null }
 *
 * Pausing without hours lasts until someone resumes it.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const { conversationId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const body = await readJson(request);

  const update: Update = {};
  if (body.automation === "pause") {
    const hours = Number(body.hours);
    update.is_automation_paused = true;
    update.automation_paused_until =
      hours > 0 ? new Date(Date.now() + hours * 3_600_000).toISOString() : null;
  } else if (body.automation === "resume") {
    update.is_automation_paused = false;
    update.automation_paused_until = null;
    update.needs_human = false;
    update.handoff_note = null;
  }
  if (body.needsHuman === false) {
    update.needs_human = false;
    update.handoff_note = null;
  }
  if (body.assignedTo === null) {
    update.assigned_to = null;
  } else if (typeof body.assignedTo === "string") {
    const { data: member } = await ctx.supabase
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", ctx.workspace.id)
      .eq("user_id", body.assignedTo)
      .maybeSingle();
    if (!member) return apiError("That person is not on this team");
    update.assigned_to = body.assignedTo;
  }
  if (Object.keys(update).length === 0) return apiError("Nothing to change");

  const { data: conversation, error } = await ctx.supabase
    .from("conversations")
    .update(update)
    .eq("id", conversationId)
    .eq("workspace_id", ctx.workspace.id)
    .select("*")
    .maybeSingle();
  if (error) return apiError(error.message, 500);
  if (!conversation) return apiError("Conversation not found", 404);

  if (body.automation === "pause") {
    await stopActiveSessions(await createServiceClient(), {
      contactId: conversation.contact_id,
      channelId: conversation.channel_id,
    });
  }
  return NextResponse.json(conversation);
}
