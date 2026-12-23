"use client";

import { useState, useEffect } from "react";
import { X, RotateCcw, Loader2, History } from "lucide-react";
import type { Viewport } from "@xyflow/react";
import { ConfirmDialog } from "@/components/confirm-dialog";

interface Version {
  id: string;
  version: number;
  name: string;
  published_by: string | null;
  created_at: string;
}

export interface RestoredDraft {
  nodes: unknown;
  edges: unknown;
  viewport?: Viewport | null;
}

interface VersionHistoryPanelProps {
  flowId: string;
  currentVersion: number;
  isLive: boolean;
  onClose: () => void;
  onRestore: (draft: RestoredDraft) => void;
}

export function VersionHistoryPanel({
  flowId,
  currentVersion,
  isLive,
  onClose,
  onRestore,
}: VersionHistoryPanelProps) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch(`/api/v1/flows/${flowId}/versions`);
        if (res.ok) {
          const data = await res.json();
          setVersions(data);
        } else {
          setError("Could not load the versions");
        }
      } catch {
        setError("Could not load the versions");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [flowId, currentVersion]);

  async function handleRestore(versionId: string) {
    setRestoring(versionId);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/flows/${flowId}/versions/${versionId}/restore`,
        { method: "POST" }
      );
      if (res.ok) {
        onRestore(await res.json());
      } else {
        const body = await res.json().catch(() => null);
        setError(body?.error || "Could not restore this version");
      }
    } catch {
      setError("Could not restore this version");
    } finally {
      setRestoring(null);
    }
  }

  function formatDate(dateString: string) {
    return new Date(dateString).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  return (
    <div className="w-80 border-l border-border bg-card overflow-y-auto">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-sm font-semibold">Version History</h3>
        </div>
        <button
          onClick={onClose}
          className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-4">
        {error && <p className="mb-3 text-xs font-medium text-destructive">{error}</p>}
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : versions.length === 0 ? (
          <div className="py-8 text-center">
            <History className="mx-auto h-8 w-8 text-muted-foreground/50" />
            <p className="mt-2 text-sm text-muted-foreground">
              No versions yet
            </p>
            <p className="mt-1 text-xs text-muted-foreground/70">
              Publish your flow to create the first version.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {versions.map((v) => (
              <div
                key={v.id}
                className="rounded-lg border border-border p-3 transition-colors hover:bg-accent/50"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">v{v.version}</span>
                    {v.version === currentVersion && (
                      <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                        {isLive ? "live" : "latest"}
                      </span>
                    )}
                  </div>
                                      <button
                      onClick={() => setConfirmRestore(v.id)}
                      disabled={restoring === v.id}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
                    >
                      {restoring === v.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3 w-3" />
                      )}
                      Restore
                    </button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {v.name}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground/70">
                  {formatDate(v.created_at)}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={!!confirmRestore}
        title="Restore version"
        message="The current draft, including unsaved changes, is replaced with this version. What is live stays the same until you publish."
        confirmLabel="Restore"
        onConfirm={() => {
          if (confirmRestore) handleRestore(confirmRestore);
          setConfirmRestore(null);
        }}
        onCancel={() => setConfirmRestore(null)}
      />
    </div>
  );
}
