import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/types/database";
import {
  eachContactPage,
  matchesSegment,
  segmentProblem,
  type SegmentContact,
  type SegmentFilter,
} from "@/lib/segments";

type Client = SupabaseClient<Database>;

/** Pause between two recipients, so a broadcast never looks like a burst of spam. */
const SPACING_MS = 1_000;
const WINDOW_MS = 24 * 3_600_000;
const WINDOWED = ["instagram", "facebook", "whatsapp"];

export interface Audience {
  recipients: Array<{ contactId: string; channelId: string }>;
  /** Match the segment, but Meta's 24-hour rule or a missing chat makes them unreachable. */
  unreachable: number;
}

/** The channel to use for a contact, or null when none can take a message now. */
export function pickBroadcastChannel(
  contact: SegmentContact,
  filter: SegmentFilter | null,
  now = Date.now()
): string | null {
  const wanted = (filter?.groups ?? [])
    .flatMap((g) => g.rules)
    .filter((r) => r.field === "platform" && r.operator !== "not_equals")
    .map((r) => r.value);
  const options = contact.channels.flatMap((channel) => {
    if (wanted.length && !wanted.includes(channel.platform)) return [];
    const conversation = contact.conversations.find((c) => c.channelId === channel.id);
    if (!conversation?.lateConversationId) return [];
    const at = Date.parse(conversation.lastInboundAt ?? contact.lastInteractionAt ?? "");
    if (WINDOWED.includes(channel.platform) && !(now - at < WINDOW_MS)) return [];
    return [{ id: channel.id, at: at || 0 }];
  });
  return options.sort((a, b) => b.at - a.at)[0]?.id ?? null;
}

export async function resolveAudience(
  supabase: Client,
  workspaceId: string,
  filter: SegmentFilter | null
): Promise<Audience> {
  const audience: Audience = { recipients: [], unreachable: 0 };
  for await (const page of eachContactPage(supabase, workspaceId)) {
    for (const contact of page) {
      if (!contact.isSubscribed || !matchesSegment(contact, filter)) continue;
      const channelId = pickBroadcastChannel(contact, filter);
      if (channelId) audience.recipients.push({ contactId: contact.id, channelId });
      else audience.unreachable++;
    }
  }
  return audience;
}

export type StartResult =
  | { ok: true; recipients: number; unreachable: number }
  | { ok: false; error: string };

/** Claims a draft or scheduled broadcast and queues one job per recipient. */
export async function startBroadcast(
  /** Service client: recipients and jobs are not writable from the browser. */
  supabase: Client,
  broadcastId: string,
  workspaceId: string
): Promise<StartResult> {
  const { data: broadcast } = await supabase
    .from("broadcasts")
    .select("*")
    .eq("id", broadcastId)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (!broadcast) return { ok: false, error: "Broadcast not found" };
  if (broadcast.status !== "draft" && broadcast.status !== "scheduled") {
    return { ok: false, error: `This broadcast is already ${broadcast.status}` };
  }
  if (!(broadcast.message_content as { text?: string } | null)?.text?.trim()) {
    return { ok: false, error: "Write a message first" };
  }
  const filter = broadcast.segment_filter as unknown as SegmentFilter | null;
  const problem = segmentProblem(filter);
  if (problem) return { ok: false, error: problem };

  const audience = await resolveAudience(supabase, workspaceId, filter);
  if (audience.recipients.length === 0) {
    return {
      ok: false,
      error: audience.unreachable
        ? `Nobody can be reached right now: all ${audience.unreachable} matching contacts last wrote more than 24 hours ago, and Meta only allows messages within that time.`
        : "No subscribed contacts match this audience",
    };
  }

  // A second click or an overlapping cron run must not send everything twice.
  const { data: claimed, error } = await supabase
    .from("broadcasts")
    .update({ status: "sending", total_recipients: audience.recipients.length })
    .eq("id", broadcastId)
    .eq("status", broadcast.status)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!claimed?.length) return { ok: false, error: "This broadcast is already being sent" };

  try {
    let position = 0;
    for (let i = 0; i < audience.recipients.length; i += 200) {
      const { data: rows, error: insertError } = await supabase
        .from("broadcast_recipients")
        .insert(
          audience.recipients.slice(i, i + 200).map((r) => ({
            broadcast_id: broadcastId,
            contact_id: r.contactId,
            channel_id: r.channelId,
            status: "pending",
          }))
        )
        .select("id");
      if (insertError) throw new Error(insertError.message);
      const { error: jobError } = await supabase.from("scheduled_jobs").insert(
        (rows ?? []).map((row) => ({
          type: "send_broadcast",
          payload: { broadcastId, recipientId: row.id } as unknown as Json,
          run_at: new Date(Date.now() + position++ * SPACING_MS).toISOString(),
        }))
      );
      if (jobError) throw new Error(jobError.message);
    }
  } catch (err) {
    // Nothing may trickle out of a half-queued broadcast.
    await supabase
      .from("scheduled_jobs")
      .delete()
      .eq("type", "send_broadcast")
      .eq("status", "pending")
      .contains("payload", { broadcastId });
    await supabase.from("broadcasts").update({ status: "cancelled" }).eq("id", broadcastId);
    return { ok: false, error: `Could not queue: ${err instanceof Error ? err.message : err}` };
  }
  return { ok: true, recipients: audience.recipients.length, unreachable: audience.unreachable };
}

/** Starts broadcasts whose planned time has come. */
export async function startDueBroadcasts(supabase: Client) {
  const { data } = await supabase
    .from("broadcasts")
    .select("id, workspace_id")
    .eq("status", "scheduled")
    .lte("scheduled_for", new Date().toISOString());
  for (const broadcast of data ?? []) {
    const result = await startBroadcast(supabase, broadcast.id, broadcast.workspace_id);
    if (!result.ok) {
      console.error(`Scheduled broadcast ${broadcast.id} did not start: ${result.error}`);
      await supabase
        .from("broadcasts")
        .update({ status: "cancelled" })
        .eq("id", broadcast.id)
        .eq("status", "scheduled");
    }
  }
}
