import { NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";
import { createZernioClient } from "@/lib/zernio-client";
import { syncChannels } from "@/lib/channel-sync";

export const maxDuration = 60;

/** POST /api/v1/channels/sync: also run by the page Zernio returns to after connecting. */
export async function POST() {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace } = ctx;
  if (!workspace.late_api_key_encrypted) {
    return apiError("Zernio API key not configured. Go to Settings first.");
  }

  try {
    const synced = await syncChannels(
      supabase,
      createZernioClient(workspace.late_api_key_encrypted),
      workspace.id
    );
    const { data: channels } = await supabase
      .from("channels")
      .select("*")
      .eq("workspace_id", workspace.id)
      .order("created_at", { ascending: false });
    return NextResponse.json({ channels: channels ?? [], synced });
  } catch (error) {
    console.error("Failed to sync channels:", error);
    return apiError(
      `Failed to sync channels: ${error instanceof Error ? error.message : error}`,
      502
    );
  }
}
