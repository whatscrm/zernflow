"use client";

import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  type Connection,
  type Node,
  type Edge,
  type NodeTypes,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Save, Rocket, Loader2, History, Play, Download, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { createClient } from "@/lib/supabase/client";
import type { Database } from "@/lib/types/database";
import type { FlowProblem } from "@/lib/flow-engine/graph";

import { NodePalette } from "./node-palette";
import { TriggerNode } from "./nodes/trigger-node";
import { SendMessageNode } from "./nodes/send-message-node";
import { ConditionNode } from "./nodes/condition-node";
import { DelayNode } from "./nodes/delay-node";
import { ACTION_TYPES, ActionNode } from "./nodes/action-node";
import { AiResponseNode } from "./nodes/AiResponseNode";
import { NodeConfigSidebar } from "./panels/NodeConfigSidebar";
import { VersionHistoryPanel, type RestoredDraft } from "./panels/VersionHistoryPanel";
import { TestPanel } from "./panels/TestPanel";
import { FlowContext } from "./panels/use-builder-rows";
import {
  behaviourKey,
  cleanEdges,
  draftKey,
  loadGraph,
  shiftSplitEdges,
  splitPaths,
  toSaved,
} from "./graph-utils";

type Flow = Database["public"]["Tables"]["flows"]["Row"];

const nodeTypes: NodeTypes = {
  trigger: TriggerNode,
  sendMessage: SendMessageNode,
  condition: ConditionNode,
  delay: DelayNode,
  action: ActionNode,
  aiResponse: AiResponseNode,
  // Templates and imported flows store the real type instead of "action"
  ...Object.fromEntries(ACTION_TYPES.map((type) => [type, ActionNode])),
};

class RequestError extends Error {
  constructor(
    message: string,
    readonly problems: FlowProblem[]
  ) {
    super(message);
  }
}

async function request(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok) throw new RequestError(result?.error || `error ${res.status}`, result?.problems ?? []);
  return result;
}

const messageOf = (err: unknown) =>
  err instanceof RequestError ? err.message : "no connection to the server";

interface FlowCanvasProps {
  flow: Flow;
}

let nodeId = 0;
function getNodeId() {
  return `node_${Date.now()}_${nodeId++}`;
}

/** What the panel shows for a new step is also what gets saved. */
const ACTION_DEFAULTS: Record<string, Record<string, unknown>> = {
  askQuestion: { question: "", answerType: "text", maxRetries: 2, timeout: 24, timeoutUnit: "hours" },
  smartDelay: { timeout: 24, timeoutUnit: "hours" },
  httpRequest: { method: "GET", url: "" },
  abSplit: { paths: splitPaths({}) },
  goToFlow: { returnAfter: false },
};

function getDefaultData(type: string, actionType?: string): Record<string, unknown> {
  switch (type) {
    case "trigger":
      return { triggerType: "keyword", keywords: [] };
    case "sendMessage":
      return { messages: [] };
    case "condition":
      return { conditions: [], logic: "and" };
    case "delay":
      return { duration: 5, unit: "minutes" };
    case "aiResponse":
      return { systemPrompt: "", model: "openai/gpt-4o-mini", temperature: 0.7, maxTokens: 500, contextMessages: 10 };
    case "action":
      return { actionType: actionType || "addTag", ...ACTION_DEFAULTS[actionType ?? ""] };
    default:
      return {};
  }
}

function FlowCanvasInner({ flow }: FlowCanvasProps) {
  const router = useRouter();
  const { screenToFlowPosition, fitView, setViewport } = useReactFlow();

  const [initial] = useState(() => loadGraph(flow.nodes, flow.edges));
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  const [flowName, setFlowName] = useState(flow.name);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [versionPanelOpen, setVersionPanelOpen] = useState(false);
  const [testPanelOpen, setTestPanelOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<FlowProblem[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);

  // Three copies can differ: the canvas, the saved draft, and what customers get.
  const [savedKey, setSavedKey] = useState(() =>
    draftKey(flow.name, initial.nodes, initial.edges)
  );
  const [savedName, setSavedName] = useState(flow.name);
  const [status, setStatus] = useState(flow.status);
  const [version, setVersion] = useState(flow.version);
  const [liveKey, setLiveKey] = useState<string | null>(null);
  const isDirty = useMemo(
    () => draftKey(flowName, nodes, edges) !== savedKey,
    [flowName, nodes, edges, savedKey]
  );
  const isLive = status === "published";
  const hasUnpublished = useMemo(
    () => isLive && liveKey !== null && behaviourKey(nodes, edges) !== liveKey,
    [isLive, liveKey, nodes, edges]
  );

  useEffect(() => {
    if (flow.status !== "published") return;
    let current = true;
    createClient()
      .from("flow_versions")
      .select("nodes, edges")
      .eq("flow_id", flow.id)
      .eq("version", flow.version)
      .maybeSingle()
      .then(({ data }) => {
        if (!current || !data) return;
        const live = loadGraph(data.nodes, data.edges);
        // A publish made meanwhile has already set a newer one
        setLiveKey((key) => key ?? behaviourKey(live.nodes, live.edges));
      });
    return () => {
      current = false;
    };
  }, [flow.id, flow.status, flow.version]);

  // Closing the tab, and links of the dashboard around the editor
  useEffect(() => {
    if (!isDirty) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onLinkClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveTo(url.pathname + url.search);
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onLinkClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onLinkClick, true);
    };
  }, [isDirty]);

  const selectedNode = selectedNodeId
    ? nodes.find((n) => n.id === selectedNodeId) || null
    : null;

  const onConnect = useCallback(
    (connection: Connection) => {
      setEdges((eds) =>
        addEdge(
          {
            ...connection,
            animated: true,
            style: { stroke: "var(--border)", strokeWidth: 2 },
          },
          // Only one step can follow each connection point, so a new line replaces the old one
          eds.filter(
            (e) =>
              e.source !== connection.source ||
              (e.sourceHandle ?? null) !== (connection.sourceHandle ?? null)
          )
        )
      );
    },
    [setEdges]
  );

  const onDragOver = useCallback((event: DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();

      const raw = event.dataTransfer.getData("application/reactflow");
      if (!raw) return;

      const { type, nodeType, actionType } = JSON.parse(raw) as {
        type: string;
        nodeType: string;
        actionType?: string;
      };

      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      const newNode: Node = {
        id: getNodeId(),
        type,
        position,
        data: getDefaultData(type, actionType || nodeType),
      };

      setNodes((nds) => [...nds, newNode]);
    },
    [screenToFlowPosition, setNodes]
  );

  const onNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      setSelectedNodeId(node.id);
    },
    []
  );

  const onPaneClick = useCallback(() => {
    setSelectedNodeId(null);
  }, []);

  const onNodeDataChange = useCallback(
    (nodeId: string, newData: Record<string, unknown>) => {
      const before = nodes.find((n) => n.id === nodeId);
      if (!before) return;
      const after = { ...before, data: newData };
      const nextNodes = nodes.map((n) => (n.id === nodeId ? after : n));
      setNodes((nds) => nds.map((n) => (n.id === nodeId ? { ...n, data: newData } : n)));
      // A deleted button or path takes its connection with it
      setEdges((eds) => cleanEdges(nextNodes, shiftSplitEdges(before, after, eds)));
    },
    [nodes, setNodes, setEdges]
  );

  const focusNode = useCallback(
    (nodeId: string) => {
      setVersionPanelOpen(false);
      setTestPanelOpen(false);
      setSelectedNodeId(nodeId);
      setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === nodeId })));
      fitView({ nodes: [{ id: nodeId }], maxZoom: 1, duration: 300 });
    },
    [setNodes, fitView]
  );

  const closeSidebar = useCallback(() => {
    setSelectedNodeId(null);
  }, []);

  const deleteNode = useCallback(
    (nodeId: string) => {
      setNodes((nds) => nds.filter((n) => n.id !== nodeId));
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      setSelectedNodeId(null);
    },
    [setNodes, setEdges]
  );

  /** Saves the draft; false when it did not reach the server. */
  const saveFlow = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      await request(`/api/v1/flows/${flow.id}`, "PUT", {
        name: flowName,
        ...toSaved(nodes, edges),
      });
      setSavedKey(draftKey(flowName, nodes, edges));
      setSavedName(flowName);
      setLastSaved(new Date());
      return true;
    } catch (err) {
      setError(`Not saved: ${messageOf(err)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [flowName, nodes, edges, flow.id]);

  const handleDelete = useCallback(async () => {
    setDeleting(true);
    try {
      await request(`/api/v1/flows/${flow.id}`, "DELETE");
      router.push("/dashboard/flows");
    } catch (err) {
      setError(`Not deleted: ${messageOf(err)}`);
      setDeleting(false);
    }
  }, [flow.id, router]);

  const handlePublish = useCallback(async () => {
    setPublishing(true);
    setProblems([]);
    try {
      // Publishing works on the saved draft: an unsaved one would put old content live
      if (!(await saveFlow())) return;
      const published = await request(`/api/v1/flows/${flow.id}/publish`, "POST");
      setStatus("published");
      setVersion(published.version);
      setLiveKey(behaviourKey(nodes, edges));
      router.refresh();
    } catch (err) {
      setError(`Not published: ${messageOf(err)}`);
      if (err instanceof RequestError && err.problems.length > 0) {
        setProblems(err.problems);
        const first = err.problems.find((p) => p.nodeId)?.nodeId;
        if (first) focusNode(first);
      }
    } finally {
      setPublishing(false);
    }
  }, [saveFlow, flow.id, nodes, edges, router, focusNode]);

  const handleUnpublish = useCallback(async () => {
    setPublishing(true);
    setError(null);
    try {
      const result = await request(`/api/v1/flows/${flow.id}/publish`, "DELETE");
      setStatus(result.status);
      router.refresh();
    } catch (err) {
      setError(`Still live: ${messageOf(err)}`);
    } finally {
      setPublishing(false);
    }
  }, [flow.id, router]);

  const handleRestore = useCallback(
    (draft: RestoredDraft) => {
      const restored = loadGraph(draft.nodes, draft.edges);
      setNodes(restored.nodes);
      setEdges(restored.edges);
      setSelectedNodeId(null);
      setProblems([]);
      setError(null);
      // The server already stored it as the draft; the name was not part of that
      setSavedKey(draftKey(savedName, restored.nodes, restored.edges));
      const viewport = draft.viewport;
      requestAnimationFrame(() => (viewport ? setViewport(viewport) : fitView()));
    },
    [savedName, setNodes, setEdges, setViewport, fitView]
  );

  const leave = useCallback(
    (href: string) => (isDirty ? setLeaveTo(href) : router.push(href)),
    [isDirty, router]
  );

  return (
    <div className="flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2">
        <div className="flex items-center gap-3">
          <button
            onClick={() => leave("/dashboard/flows")}
            className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          <div className="h-5 w-px bg-border" />
          <input
            type="text"
            value={flowName}
            onChange={(e) => setFlowName(e.target.value)}
            className="w-auto max-w-[200px] border-none bg-transparent text-sm font-semibold outline-none focus:ring-0"
            style={{ width: `${Math.max(flowName.length, 8)}ch` }}
            placeholder="Flow name"
          />
          <span
            className={cn(
              "inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium",
              hasUnpublished
                ? "bg-amber-100 text-amber-800"
                : isLive
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-muted text-muted-foreground"
            )}
            title={
              hasUnpublished
                ? `Customers still get version ${version}. Publish to make your changes live.`
                : undefined
            }
          >
            {isLive ? `Live v${version}${hasUnpublished ? " · unpublished changes" : ""}` : status}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isDirty ? (
            <span className="whitespace-nowrap text-xs text-amber-600">Unsaved changes</span>
          ) : (
            lastSaved && (
              <span className="whitespace-nowrap text-xs text-muted-foreground">
                Saved {lastSaved.toLocaleTimeString()}
              </span>
            )
          )}
          <button
            onClick={() => {
              setTestPanelOpen(!testPanelOpen);
              if (!testPanelOpen) {
                setVersionPanelOpen(false);
                setSelectedNodeId(null);
              }
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors",
              testPanelOpen
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-background hover:bg-accent"
            )}
          >
            <Play className="h-3.5 w-3.5" />
            Test
          </button>
          <button
            onClick={() => {
              setVersionPanelOpen(!versionPanelOpen);
              if (!versionPanelOpen) {
                setTestPanelOpen(false);
                setSelectedNodeId(null);
              }
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors",
              versionPanelOpen
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-background hover:bg-accent"
            )}
          >
            <History className="h-3.5 w-3.5" />
            History
          </button>
          <button
            onClick={() => {
              const exportData = {
                name: flowName,
                description: flow.description || null,
                ...toSaved(nodes, edges),
                version: version || 1,
                exportedAt: new Date().toISOString(),
                source: "zernflow",
              };
              const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `${flowName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.flow.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Export
          </button>
          <button
            onClick={saveFlow}
            disabled={saving || publishing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save
          </button>
          <button
            onClick={handlePublish}
            disabled={saving || publishing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {publishing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Rocket className="h-3.5 w-3.5" />
            )}
            Publish
          </button>
          {isLive && (
            <button
              onClick={() => setConfirmUnpublish(true)}
              disabled={publishing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent transition-colors disabled:opacity-50"
            >
              Unpublish
            </button>
          )}
          <button
            onClick={() => setConfirmDelete(true)}
            disabled={deleting}
            className="rounded-lg p-2 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400"
            title="Delete flow"
          >
            {deleting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Trash2 className="h-4 w-4" />
            )}
          </button>
          <ConfirmDialog
            open={confirmDelete}
            title="Delete flow"
            message={`"${flowName}" and its triggers, versions, and run history will be permanently deleted. This cannot be undone.`}
            confirmLabel="Delete"
            destructive
            onConfirm={() => {
              setConfirmDelete(false);
              handleDelete();
            }}
            onCancel={() => setConfirmDelete(false)}
          />
          <ConfirmDialog
            open={confirmUnpublish}
            title="Unpublish flow"
            message="The flow stops answering right away, and conversations that are in the middle of it end. Your draft is kept."
            confirmLabel="Unpublish"
            onConfirm={() => {
              setConfirmUnpublish(false);
              handleUnpublish();
            }}
            onCancel={() => setConfirmUnpublish(false)}
          />
          <ConfirmDialog
            open={leaveTo !== null}
            title="Leave without saving?"
            message="Your latest changes to this flow are not saved and will be lost."
            confirmLabel="Leave"
            cancelLabel="Stay"
            destructive
            onConfirm={() => {
              const href = leaveTo;
              setLeaveTo(null);
              if (href) router.push(href);
            }}
            onCancel={() => setLeaveTo(null)}
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-border bg-red-50 px-4 py-2 text-xs text-red-800 dark:bg-red-950 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="flex-1">
            <p className="font-medium">{error}</p>
            {problems.length > 0 && (
              <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">
                {problems.map((p, i) => (
                  <li key={i}>
                    {p.nodeId ? (
                      <button className="underline" onClick={() => focusNode(p.nodeId!)}>
                        {p.message}
                      </button>
                    ) : (
                      p.message
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            aria-label="Dismiss"
            onClick={() => {
              setError(null);
              setProblems([]);
            }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Canvas area */}
      <div className="flex flex-1 overflow-hidden">
        <NodePalette />
        <div className="flex-1">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            nodeTypes={nodeTypes}
            fitView
            deleteKeyCode={["Backspace", "Delete"]}
            proOptions={{ hideAttribution: true }}
            className="bg-background"
          >
            <Background gap={16} size={1} className="!bg-background" />
            <Controls
              className="!border-border !bg-card !shadow-sm [&>button]:!border-border [&>button]:!bg-card [&>button]:!text-foreground [&>button:hover]:!bg-accent"
            />
            <MiniMap
              className="!border-border !bg-card"
              nodeColor={() => "var(--primary)"}
              maskColor="rgba(0, 0, 0, 0.1)"
            />
          </ReactFlow>
        </div>
        {selectedNode && !versionPanelOpen && !testPanelOpen && (
          <NodeConfigSidebar
            node={selectedNode}
            nodes={nodes}
            edges={edges}
            onChange={onNodeDataChange}
            onClose={closeSidebar}
            onDelete={deleteNode}
          />
        )}
        {versionPanelOpen && (
          <VersionHistoryPanel
            flowId={flow.id}
            currentVersion={version}
            isLive={isLive}
            onClose={() => setVersionPanelOpen(false)}
            onRestore={handleRestore}
          />
        )}
        {testPanelOpen && (
          <TestPanel
            nodes={nodes}
            edges={edges}
            onClose={() => setTestPanelOpen(false)}
            onHighlightNode={(nodeId) => {
              // Scroll to and highlight the node
              const node = nodes.find((n) => n.id === nodeId);
              if (node) setSelectedNodeId(nodeId);
            }}
          />
        )}
      </div>
    </div>
  );
}

export function FlowCanvas({ flow }: FlowCanvasProps) {
  const context = useMemo(
    () => ({ flowId: flow.id, workspaceId: flow.workspace_id }),
    [flow.id, flow.workspace_id]
  );
  return (
    <ReactFlowProvider>
      <FlowContext.Provider value={context}>
        {/* Keyed, so opening another flow never shows this one's nodes */}
        <FlowCanvasInner key={flow.id} flow={flow} />
      </FlowContext.Provider>
    </ReactFlowProvider>
  );
}
