import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { Zernio } from "@/lib/zernio-client";
import { isSupportedPlatform } from "@/lib/platforms";
import { backfillInboxConversations } from "@/lib/inbox-sync";
import {
  WEBHOOK_EVENTS,
  ensureWebhookRegistered,
  getOrCreateWorkspaceWebhookSecret,
} from "@/lib/zernio-webhook";

export interface SyncReport {
  created: number;
  updated: number;
  deactivated: number;
  conversationsImported: number;
  /** False when there was more history than one request can import. */
  importComplete: boolean;
  skipped: string[];
  failed: string[];
  /** Why messages will not arrive, if the webhook could not be registered. */
  webhookError?: string;
}

/** Brings channels, webhook and inbox in line with the accounts connected in Zernio. */
export async function syncChannels(
  supabase: SupabaseClient<Database>,
  zernio: Zernio,
  workspaceId: string
): Promise<SyncReport> {
  const report: SyncReport = {
    created: 0,
    updated: 0,
    deactivated: 0,
    conversationsImported: 0,
    importComplete: true,
    skipped: [],
    failed: [],
  };

  // Without limit and page, Zernio returns every connected account.
  const res = await zernio.accounts.listAccounts();
  if (!Array.isArray(res.data?.accounts)) {
    throw new Error("Zernio did not return an account list");
  }
  const accounts = res.data.accounts as Array<{
    _id?: string;
    platform: string;
    username?: string;
    displayName?: string;
    profilePicture?: string | null;
  }>;

  const { data: existing, error } = await supabase
    .from("channels")
    .select("*")
    .eq("workspace_id", workspaceId);
  if (error) throw new Error(error.message);
  const byAccountId = new Map((existing ?? []).map((c) => [c.late_account_id, c]));

  const skipped = new Set<string>();
  for (const account of accounts) {
    if (!account._id) continue;
    // A Zernio key also carries accounts without an inbox (TikTok, YouTube, ads...).
    if (!isSupportedPlatform(account.platform)) {
      skipped.add(account.platform);
      continue;
    }
    const details = {
      username: account.username || null,
      display_name: account.displayName || account.username || null,
      profile_picture: account.profilePicture || null,
    };
    const channel = byAccountId.get(account._id);
    if (!channel) {
      const { error: insertError } = await supabase.from("channels").insert({
        workspace_id: workspaceId,
        platform: account.platform,
        late_account_id: account._id,
        ...details,
        is_active: true,
      });
      if (insertError) report.failed.push(`${account.platform}: ${insertError.message}`);
      else report.created++;
    } else if (
      channel.username !== details.username ||
      channel.display_name !== details.display_name ||
      channel.profile_picture !== details.profile_picture
    ) {
      await supabase.from("channels").update(details).eq("id", channel.id);
      report.updated++;
    }
  }
  report.skipped = [...skipped];

  const connected = new Set(accounts.map((a) => a._id));
  for (const channel of existing ?? []) {
    if (channel.is_active && !connected.has(channel.late_account_id)) {
      await supabase.from("channels").update({ is_active: false }).eq("id", channel.id);
      report.deactivated++;
    }
  }

  try {
    const secret = await getOrCreateWorkspaceWebhookSecret(supabase, workspaceId);
    await ensureWebhookRegistered(zernio, {
      appUrl: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      secret,
      events: WEBHOOK_EVENTS,
    });
  } catch (err) {
    console.error("Webhook registration failed:", err);
    report.webhookError = err instanceof Error ? err.message : String(err);
  }

  const { data: active } = await supabase
    .from("channels")
    .select("id, late_account_id, platform")
    .eq("workspace_id", workspaceId)
    .eq("is_active", true);
  const backfill = await backfillInboxConversations({
    supabase,
    zernio,
    workspaceId,
    channels: active ?? [],
  });
  report.conversationsImported = backfill.imported;
  report.importComplete = backfill.complete;
  return report;
}
