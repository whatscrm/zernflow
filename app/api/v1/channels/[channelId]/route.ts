import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse } from "@/lib/api";
import { createZernioClient } from "@/lib/zernio-client";

/**
 * DELETE /api/v1/channels/[channelId]
 *
 * Permanently deletes a channel: disconnects the account on Zernio first
 * (otherwise a sync would re-create it), then deletes the local row (cascades
 * conversations, contact links, etc.).
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ channelId: string }> }
) {
  const { channelId } = await params;
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;
  const { supabase, workspace } = ctx;

  const { data: channel } = await supabase
    .from("channels")
    .select("id, late_account_id")
    .eq("id", channelId)
    .eq("workspace_id", workspace.id)
    .single();
  if (!channel) return apiError("Channel not found", 404);

  if (workspace.late_api_key_encrypted) {
    try {
      await createZernioClient(workspace.late_api_key_encrypted).accounts.deleteAccount({
        path: { accountId: channel.late_account_id },
      });
    } catch (error) {
      // The client throws on any non-2xx. 404 means it is already gone; fine.
      const status = (error as { statusCode?: number; status?: number }) ?? {};
      if ((status.statusCode ?? status.status) !== 404) {
        console.error("Failed to disconnect Zernio account:", error);
        return apiError(
          `Failed to disconnect on Zernio: ${error instanceof Error ? error.message : error}`,
          502
        );
      }
    }
  }

  const { error } = await supabase
    .from("channels")
    .delete()
    .eq("id", channelId)
    .eq("workspace_id", workspace.id);
  if (error) return apiError(error.message, 500);
  return NextResponse.json({ ok: true });
}
