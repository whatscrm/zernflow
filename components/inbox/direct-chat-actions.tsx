"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { directChats, type DirectChat } from "@/lib/direct-chat";
import { platformLabel } from "@/lib/platforms";

/** Continues a chat by hand in the contact's app when it can't be sent from here. */
export function DirectChatActions({ contactId, text }: { contactId: string; text: string }) {
  const [chats, setChats] = useState<DirectChat[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    void createClient()
      .from("contact_channels")
      .select("platform_username, platform_sender_id, channels(platform)")
      .eq("contact_id", contactId)
      .then(({ data }) => {
        if (stale) return;
        setChats(
          directChats(
            (data ?? []).map((row) => ({
              platform: (row.channels as unknown as { platform: string } | null)?.platform ?? "",
              username: row.platform_username,
              senderId: row.platform_sender_id,
            }))
          )
        );
      });
    return () => {
      stale = true;
    };
  }, [contactId]);

  /** The link itself opens the chat; this only puts the message on the clipboard. */
  async function copy(chat: DirectChat) {
    const app = platformLabel(chat.platform);
    if (chat.prefills || !text.trim()) {
      setStatus(null);
      return;
    }
    try {
      await navigator.clipboard.writeText(text.trim());
      setStatus(`Message copied. Paste it in ${app} and send it there.`);
    } catch {
      setStatus(`The message could not be copied. Copy it from the box below into ${app}.`);
    }
  }

  if (chats.length === 0) return null;

  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {chats.map((chat) => (
          <span key={chat.url("")} className="inline-flex items-center gap-2">
            <a
              href={chat.url(text)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => void copy(chat)}
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 font-medium text-primary-foreground hover:opacity-90"
            >
              {text.trim() && !chat.prefills
                ? `Copy and open ${platformLabel(chat.platform)}`
                : `Open ${platformLabel(chat.platform)}`}
              <ExternalLink className="h-3 w-3" />
            </a>
            {chat.profileUrl && (
              <a
                href={chat.profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                Profile
              </a>
            )}
          </span>
        ))}
      </div>
      <p role="status">
        {status ?? "It is sent from the account you are signed in to there, not from here."}
      </p>
    </div>
  );
}
