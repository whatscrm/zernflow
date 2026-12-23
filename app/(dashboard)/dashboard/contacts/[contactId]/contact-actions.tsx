"use client";

import { useState, useTransition } from "react";
import { BellOff, BellRing, ListOrdered, Loader2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { enrollContact } from "@/lib/actions/sequences";
import { setContactSubscribed } from "../actions";

const buttonClass =
  "inline-flex items-center gap-2 rounded-lg border border-input px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50";
const selectClass =
  "rounded-lg border border-input bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

export function ContactActions({
  contactId,
  isSubscribed,
  sequences,
  channels,
}: {
  contactId: string;
  isSubscribed: boolean;
  /** Active sequences only: others don't take contacts. */
  sequences: { id: string; name: string }[];
  /** Channels where the contact has a DM thread. */
  channels: { id: string; label: string }[];
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sequenceId, setSequenceId] = useState(sequences[0]?.id ?? "");
  const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);

  function run(action: () => Promise<{ ok?: boolean; error?: string }>, success: string) {
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await action();
        setNotice(
          result.error ? { text: result.error, failed: true } : { text: success, failed: false }
        );
        if (!result.error) setAdding(false);
      } catch {
        setNotice({ text: "That did not work. Try again.", failed: true });
      }
    });
  }

  const unavailable =
    channels.length === 0
      ? "This contact has not sent a direct message yet, so sequences can't reach them."
      : sequences.length === 0
        ? "There is no active sequence. Activate one first."
        : null;

  return (
    <div className="mt-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() =>
            isSubscribed
              ? run(() => setContactSubscribed(contactId, false), "Unsubscribed")
              : setConfirming(true)
          }
          disabled={pending}
          className={buttonClass}
        >
          {isSubscribed ? <BellOff className="h-4 w-4" /> : <BellRing className="h-4 w-4" />}
          {isSubscribed ? "Unsubscribe" : "Subscribe"}
        </button>
        <button onClick={() => setAdding(!adding)} disabled={pending} className={buttonClass}>
          <ListOrdered className="h-4 w-4" />
          Add to sequence
        </button>
        {pending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        {notice && (
          <span
            role="status"
            className={notice.failed ? "text-sm text-destructive" : "text-sm text-green-600"}
          >
            {notice.text}
          </span>
        )}
      </div>

      {adding &&
        (unavailable ? (
          <p className="text-sm text-muted-foreground">{unavailable}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Sequence"
              value={sequenceId}
              onChange={(e) => setSequenceId(e.target.value)}
              className={selectClass}
            >
              {sequences.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Channel"
              value={channelId}
              onChange={(e) => setChannelId(e.target.value)}
              className={selectClass}
            >
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <button
              onClick={() =>
                run(() => enrollContact(sequenceId, contactId, channelId), "Added to the sequence")
              }
              disabled={pending || !sequenceId || !channelId}
              className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              Add
            </button>
            {!isSubscribed && (
              <p className="w-full text-xs text-amber-700 dark:text-amber-400">
                This contact is unsubscribed: the sequence will stop at its first message.
              </p>
            )}
          </div>
        ))}

      <ConfirmDialog
        open={confirming}
        title="Subscribe contact"
        message="Only subscribe people who asked for your messages. If this contact opted out, messaging them again can get your account reported."
        confirmLabel="Subscribe"
        onConfirm={() => {
          setConfirming(false);
          run(() => setContactSubscribed(contactId, true), "Subscribed");
        }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
