import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson, type ApiContext } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/server";
import { crmConfig, deliver, queueLead } from "@/lib/crm";

export const maxDuration = 60;

type Params = { params: Promise<{ conversationId: string }> };

async function findConversation(ctx: ApiContext, conversationId: string) {
  const { data } = await ctx.supabase
    .from("conversations")
    .select("id, platform")
    .eq("id", conversationId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  return data;
}

async function currentState(conversationId: string) {
  const service = await createServiceClient();
  const [{ data: link }, { data: last }] = await Promise.all([
    service
      .from("crm_links")
      .select("lead_id, lead_url")
      .eq("conversation_id", conversationId)
      .maybeSingle(),
    service
      .from("crm_outbox")
      .select("status, last_error")
      .eq("conversation_id", conversationId)
      .eq("type", "LEAD_SEND")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  return {
    connected: true,
    linked: !!link,
    leadUrl: link?.lead_url ?? null,
    waiting: last?.status === "pending",
    error: last?.status === "sent" ? null : (last?.last_error ?? null),
  };
}

/** GET: whether this chat's contact is in the CRM. */
export async function GET(_request: NextRequest, { params }: Params) {
  const { conversationId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  if (!crmConfig(ctx.workspace.id)) return NextResponse.json({ connected: false });
  const conversation = await findConversation(ctx, conversationId);
  if (!conversation) return apiError("Conversation not found", 404);
  if (conversation.platform !== "instagram") return NextResponse.json({ connected: false });
  return NextResponse.json(await currentState(conversationId));
}

/** POST { note? }: sends the contact to the CRM, now if it answers, otherwise as soon as it does. */
export async function POST(request: NextRequest, { params }: Params) {
  const { conversationId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  if (!(await findConversation(ctx, conversationId))) return apiError("Conversation not found", 404);
  const { note } = await readJson(request);
  const {
    data: { user },
  } = await ctx.supabase.auth.getUser();

  const service = await createServiceClient();
  try {
    const result = await queueLead(service, {
      workspaceId: ctx.workspace.id,
      conversationId,
      source: { kind: "TEAMMATE", teammateEmail: user?.email ?? null, flowName: null },
      note: typeof note === "string" ? note : null,
    });
    if (!result.queued) return apiError(result.reason, 409);
    const { data: row } = await service.from("crm_outbox").select("*").eq("id", result.id).single();
    if (row) await deliver(service, row);
    return NextResponse.json(await currentState(conversationId));
  } catch (err) {
    console.error("Sending to the CRM failed:", err);
    return apiError("Could not send to the CRM. Try again.", 500);
  }
}
