import { createZernioClient } from "@/lib/zernio-client";

export interface HistoryMessage {
  id: string;
  direction: "inbound" | "outbound";
  text: string | null;
  attachments: Array<{ type: string; url?: string }> | null;
  createdAt: string;
}

/** Zernio says "incoming"/"outgoing"; the rest of the app says inbound/outbound. */
export function isOutgoing(direction: string | null | undefined): boolean {
  return direction === "outgoing" || direction === "outbound";
}

/** The latest messages of a conversation, oldest first. Zernio is the source of truth. */
export async function loadHistory({
  apiKey,
  accountId,
  lateConversationId,
  limit = 100,
}: {
  apiKey: string;
  accountId: string;
  lateConversationId: string;
  limit?: number;
}): Promise<HistoryMessage[]> {
  const res = await createZernioClient(apiKey).messages.getInboxConversationMessages({
    path: { conversationId: lateConversationId },
    query: { accountId, limit: Math.min(100, limit), sortOrder: "desc" },
  });
  const raw = (res.data as { messages?: Array<Record<string, any>> } | undefined)?.messages ?? [];
  return raw
    .map((m) => ({
      id: String(m.id),
      direction: isOutgoing(m.direction) ? ("outbound" as const) : ("inbound" as const),
      text: m.message ?? m.text ?? null,
      attachments: m.attachments?.length ? m.attachments : null,
      createdAt: m.sentAt ?? m.createdAt ?? new Date().toISOString(),
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
