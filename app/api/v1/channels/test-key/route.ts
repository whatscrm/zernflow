import { NextRequest, NextResponse } from "next/server";
import { apiContext, apiError, isErrorResponse, readJson } from "@/lib/api";
import { createZernioClient } from "@/lib/zernio-client";
import { syncChannels } from "@/lib/channel-sync";

export const maxDuration = 60;

/**
 * POST /api/v1/channels/test-key { apiKey, workspaceId? }
 *
 * Checks a Zernio API key. With workspaceId it also saves the key and syncs
 * channels, webhook and inbox.
 */
export async function POST(request: NextRequest) {
  const ctx = await apiContext();
  if (isErrorResponse(ctx)) return ctx;

  const { apiKey, workspaceId } = await readJson(request);
  if (typeof apiKey !== "string" || !apiKey.trim()) return apiError("apiKey is required");

  const zernio = createZernioClient(apiKey.trim());
  let accounts;
  try {
    accounts = (await zernio.accounts.listAccounts()).data?.accounts ?? [];
  } catch (err) {
    return apiError(err instanceof Error ? err.message : "Invalid API key or connection error");
  }

  let synced = null;
  if (workspaceId) {
    if (workspaceId !== ctx.workspace.id) {
      return apiError("You switched workspaces in another tab. Reload the page first.", 409);
    }
    const { error } = await ctx.supabase
      .from("workspaces")
      .update({ late_api_key_encrypted: apiKey.trim() })
      .eq("id", workspaceId)
      .select("id")
      .single();
    if (error) return apiError(`Key valid but failed to save: ${error.message}`, 500);
    try {
      synced = await syncChannels(ctx.supabase, zernio, workspaceId);
    } catch (err) {
      console.error("[test-key] sync failed:", err);
      return apiError(
        `Key saved, but the sync failed: ${err instanceof Error ? err.message : err}. Press Sync on the Channels page.`,
        502
      );
    }
  }
  return NextResponse.json({ accounts, synced });
}
