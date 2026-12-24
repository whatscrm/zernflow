"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Loader2, StickyNote, Trash2, UserPlus } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/lib/types/database";
import { teammateName, type Teammate } from "./shared";

type Note = Database["public"]["Tables"]["conversation_notes"]["Row"];

const headingClass =
  "flex items-center gap-1.5 text-xs font-medium uppercase text-muted-foreground";
const inputClass =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";
const buttonClass =
  "inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50";

/** Notes for the team. The customer never sees them. */
export function NotesSection({
  conversationId,
  workspaceId,
  userId,
  team,
}: {
  conversationId: string;
  workspaceId: string;
  userId: string;
  team: Teammate[];
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    void createClient()
      .from("conversation_notes")
      .select("*")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(100)
      .then(({ data, error: loadError }) => {
        if (stale) return;
        if (loadError) setError("Notes could not be loaded.");
        else setNotes(data);
      });
    return () => {
      stale = true;
    };
  }, [conversationId]);

  async function add() {
    if (!text.trim() || saving) return;
    setSaving(true);
    setError(null);
    const { data, error: saveError } = await createClient()
      .from("conversation_notes")
      .insert({
        workspace_id: workspaceId,
        conversation_id: conversationId,
        author_id: userId,
        text: text.trim(),
      })
      .select()
      .single();
    if (saveError) {
      setError("The note was not saved. Try again.");
    } else {
      setNotes((prev) => [data, ...prev]);
      setText("");
    }
    setSaving(false);
  }

  async function remove(id: string) {
    const { error: deleteError } = await createClient()
      .from("conversation_notes")
      .delete()
      .eq("id", id);
    if (deleteError) setError("The note was not deleted. Try again.");
    else setNotes((prev) => prev.filter((n) => n.id !== id));
  }

  return (
    <div className="space-y-2 border-b border-border p-4">
      <h4 className={headingClass}>
        <StickyNote className="h-3 w-3" />
        Team notes
      </h4>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        maxLength={4000}
        placeholder="Only your team sees this"
        aria-label="New team note"
        className={inputClass}
      />
      <button onClick={add} disabled={!text.trim() || saving} className={buttonClass}>
        {saving && <Loader2 className="h-3 w-3 animate-spin" />}
        Add note
      </button>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {notes.map((note) => (
        <div key={note.id} className="rounded-lg bg-muted/60 px-3 py-2">
          <p className="whitespace-pre-wrap break-words text-xs">{note.text}</p>
          <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
            <span>
              {teammateName(team, note.author_id)},{" "}
              {new Date(note.created_at).toLocaleString([], {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </span>
            {note.author_id === userId && (
              <button
                onClick={() => remove(note.id)}
                aria-label="Delete note"
                className="rounded p-0.5 hover:text-foreground"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

interface CrmState {
  connected: boolean;
  linked?: boolean;
  leadUrl?: string | null;
  waiting?: boolean;
  error?: string | null;
}

/** Hands the contact to the CRM. Not shown while the CRM is not connected. */
export function CrmSection({ conversationId }: { conversationId: string }) {
  const [state, setState] = useState<CrmState | null>(null);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/v1/conversations/${conversationId}/crm`;

  useEffect(() => {
    let stale = false;
    fetch(url)
      .then(async (res) => (res.ok ? ((await res.json()) as CrmState) : null))
      .then((data) => {
        if (!stale) setState(data);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [url]);

  async function send() {
    setSending(true);
    setError(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send to the CRM. Try again.");
      setState(data);
      setOpen(false);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send to the CRM. Try again.");
    } finally {
      setSending(false);
    }
  }

  if (!state?.connected) return null;

  return (
    <div className="space-y-2 border-b border-border p-4">
      <h4 className={headingClass}>
        <UserPlus className="h-3 w-3" />
        CRM
      </h4>
      {state.waiting ? (
        <p className="text-xs text-muted-foreground">
          Waiting for the CRM to answer. It is sent automatically as soon as it does.
        </p>
      ) : state.linked ? (
        state.leadUrl ? (
          <a href={state.leadUrl} target="_blank" rel="noopener noreferrer" className={buttonClass}>
            Open lead
            <ExternalLink className="h-3 w-3" />
          </a>
        ) : (
          <p className="text-xs text-muted-foreground">This contact is a lead in the CRM.</p>
        )
      ) : open ? (
        <>
          <p className="text-xs text-muted-foreground">
            For prospective studios only, not guests or existing studios. The name, contact details
            and a short summary of the chat are sent.
          </p>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder="Note for sales (optional)"
            aria-label="Note for sales"
            className={inputClass}
          />
          <div className="flex gap-2">
            <button onClick={send} disabled={sending} className={buttonClass}>
              {sending && <Loader2 className="h-3 w-3 animate-spin" />}
              {sending ? "Sending..." : "Send to CRM"}
            </button>
            <button onClick={() => setOpen(false)} disabled={sending} className={buttonClass}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button onClick={() => setOpen(true)} className={buttonClass}>
          <UserPlus className="h-3 w-3" />
          Send to CRM
        </button>
      )}
      {(error || (!state.waiting && state.error)) && (
        <p className="text-xs text-destructive">{error || state.error}</p>
      )}
    </div>
  );
}
