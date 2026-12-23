import type { Edge, Node } from "@xyflow/react";
import {
  DEFAULT_SPLIT_PATHS,
  OPTION_PREFIX,
  listOptions,
  normalizeNode,
  optionHandle,
} from "@/lib/flow-engine/graph";
import type { FlowNode, MessageItem } from "@/lib/flow-engine/types";

type SplitPath = { name: string; weight: number };

/** The type the engine runs: palette actions carry theirs in data.actionType. */
export function realType(node: Pick<Node, "type" | "data">): string {
  return normalizeNode(node as unknown as FlowNode).type;
}

export const splitPaths = (data: Record<string, unknown>): SplitPath[] =>
  Array.isArray(data.paths) && data.paths.length > 0
    ? (data.paths as SplitPath[])
    : DEFAULT_SPLIT_PATHS;

/** Handles this node is drawn with. null is the plain "next step" handle. */
export function sourceHandles(node: Pick<Node, "type" | "data">): Array<string | null> {
  switch (realType(node)) {
    case "sendMessage":
      return [
        null,
        ...listOptions(node.data.messages as MessageItem[] | undefined)
          .filter((o) => !o.isLink)
          .map((o) => o.handle),
      ];
    case "smartDelay":
    case "askQuestion":
      return [null, "no_reply"];
    case "abSplit":
      return splitPaths(node.data).map((_, i) => `split-${i}`);
    case "condition":
      return ["yes", "no"];
    default:
      return [null];
  }
}

/**
 * Buttons saved without an id are addressed by position. Writing that position
 * down as their id keeps the same handle, and deleting one no longer makes the
 * others take over its connection.
 */
function withOptionIds(messages: MessageItem[]): MessageItem[] {
  const fix = <T extends { id?: string }>(options: T[] | undefined, at: string) =>
    options?.map((o, i) => ({
      ...o,
      id: optionHandle(o, `${at}.${i}`).slice(OPTION_PREFIX.length),
    }));
  return messages.map((message, m) => ({
    ...message,
    ...(message.quickReplies && { quickReplies: fix(message.quickReplies, `q${m}`) }),
    ...(message.buttons && { buttons: fix(message.buttons, `b${m}`) }),
    ...(message.carousel && {
      carousel: {
        ...message.carousel,
        elements: (message.carousel.elements ?? []).map((el, c) => ({
          ...el,
          ...(el.buttons && { buttons: fix(el.buttons, `c${m}.${c}`) }),
        })),
      },
    }),
  }));
}

/** Edges as the engine follows them: known handles only, one per handle. */
export function cleanEdges(nodes: Node[], edges: Edge[]): Edge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const taken = new Set<string>();
  return edges.flatMap((edge) => {
    const source = byId.get(edge.source);
    if (!source || !byId.has(edge.target)) return [];
    const handles = sourceHandles(source);
    let handle = edge.sourceHandle || null;
    if (!handles.includes(handle)) {
      const type = realType(source);
      // Imported flows name the same branches differently
      if (type === "condition" && (handle === "true" || handle === "false")) {
        handle = handle === "true" ? "yes" : "no";
      } else if (type === "abSplit" && handle) {
        const index = splitPaths(source.data).findIndex((p) => p.name === handle);
        if (index < 0) return [];
        handle = `split-${index}`;
      } else if (handle === null) {
        // Drawn before this node had separate handles; it stands for every branch
      } else if (handles.includes(null) && !handle.startsWith(OPTION_PREFIX) && handle !== "no_reply") {
        handle = null;
      } else {
        return [];
      }
    }
    const key = `${edge.source}|${handle ?? ""}`;
    if (taken.has(key)) return [];
    taken.add(key);
    return [{ ...edge, sourceHandle: handle }];
  });
}

/** Removing path 1 of an A/B split renumbers the paths after it. */
export function shiftSplitEdges(before: Node, after: Node, edges: Edge[]): Edge[] {
  if (realType(after) !== "abSplit") return edges;
  const old = splitPaths(before.data);
  const next = splitPaths(after.data);
  if (next.length !== old.length - 1) return edges;
  const removed = old.findIndex((p, i) => p !== next[i]);
  return edges.flatMap((edge) => {
    if (edge.source !== after.id) return [edge];
    const index = Number(edge.sourceHandle?.replace("split-", ""));
    if (!edge.sourceHandle || !Number.isInteger(index) || index < removed) return [edge];
    return index === removed ? [] : [{ ...edge, sourceHandle: `split-${index - 1}` }];
  });
}

/** Saved JSON to canvas state. */
export function loadGraph(rawNodes: unknown, rawEdges: unknown): { nodes: Node[]; edges: Edge[] } {
  const nodes = (Array.isArray(rawNodes) ? (rawNodes as Node[]) : [])
    .filter((n) => n?.id)
    .map((n) => {
      const { selected: _selected, dragging: _dragging, measured: _measured, ...node } = n;
      const data = { ...(node.data ?? {}) };
      if (Array.isArray(data.messages)) data.messages = withOptionIds(data.messages as MessageItem[]);
      return { ...node, position: node.position ?? { x: 0, y: 0 }, data };
    });
  const edges = (Array.isArray(rawEdges) ? (rawEdges as Edge[]) : []).map((e, i) => {
    const { selected: _selected, ...edge } = e;
    return { ...edge, id: edge.id || `edge_${i}_${edge.source}_${edge.target}` };
  });
  return { nodes, edges: cleanEdges(nodes, edges) };
}

/** Canvas state to what is stored, without the editor's own bookkeeping. */
export function toSaved(nodes: Node[], edges: Edge[]) {
  return {
    nodes: nodes.map(
      ({ selected: _selected, dragging: _dragging, measured: _measured, ...node }) => node
    ),
    edges: edges.map(({ selected: _selected, ...edge }) => edge),
  };
}

// Postgres reorders object keys, so plain JSON.stringify would see changes that are not there.
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  );

export const draftKey = (name: string, nodes: Node[], edges: Edge[]) =>
  stable({ name, ...toSaved(nodes, edges) });

/** Only what changes how the flow behaves: moving a node is not an unpublished change. */
export const behaviourKey = (nodes: Node[], edges: Edge[]) =>
  stable({
    nodes: nodes.map(({ id, type, data }) => ({ id, type, data })),
    edges: edges
      .map((e) => `${e.source}|${e.sourceHandle ?? ""}|${e.target}`)
      .sort(),
  });
