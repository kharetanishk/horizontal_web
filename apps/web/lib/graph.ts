import type { Node } from "@nodemind/schemas";
import type { Edge } from "./types";

export type Graph = {
  nodes: Record<string, Node>;
  /** All edges, creation order (reply, branch and link). */
  edges: Edge[];
  /** Tree parent edge (reply or branch). Link edges never count as a parent. */
  incoming: Map<string, Edge>;
  /** Tree child edges (reply or branch). */
  out: Map<string, Edge[]>;
  /** Incoming link edges of a linked question, in link order. */
  links: Map<string, Edge[]>;
  /** Nodes with no tree parent: the main root first, then linked questions. */
  roots: Node[];
};

const byCreated = <T extends { created_at: string; id: string }>(a: T, b: T) =>
  a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1;

export function buildGraph(nodes: Record<string, Node>, edges: Record<string, Edge>): Graph {
  const list = Object.values(edges).sort(byCreated);
  const incoming = new Map<string, Edge>();
  const out = new Map<string, Edge[]>();
  const links = new Map<string, Edge[]>();
  for (const e of list) {
    if (e.type === "link") {
      links.set(e.target_id, [...(links.get(e.target_id) ?? []), e]);
      continue;
    }
    incoming.set(e.target_id, e);
    out.set(e.source_id, [...(out.get(e.source_id) ?? []), e]);
  }
  const roots = Object.values(nodes).filter((n) => !incoming.has(n.id)).sort(byCreated);
  return { nodes, edges: list, incoming, out, links, roots };
}

export const replyChild = (g: Graph, id: string) => g.out.get(id)?.find((e) => e.type === "reply")?.target_id;

/** Follow reply edges down to the end of the thread. */
export function threadLeaf(g: Graph, id: string): string {
  for (let next = replyChild(g, id); next; next = replyChild(g, id)) id = next;
  return id;
}

/** Node ids from the thread root down to `id` (stops at a linked question). */
export function pathTo(g: Graph, id: string): string[] {
  const path = [id];
  for (let e = g.incoming.get(id); e; e = g.incoming.get(e.source_id)) path.unshift(e.source_id);
  return path;
}

/** The nearest branch edge above `id` (inclusive), or null on a root thread. */
export function enclosingBranch(g: Graph, id: string): Edge | null {
  for (let e = g.incoming.get(id); e; e = g.incoming.get(e.source_id)) if (e.type === "branch") return e;
  return null;
}

/** The canvas's first question: the oldest root that isn't a linked question. */
export const mainRoot = (g: Graph) => g.roots.find((r) => !g.links.has(r.id))?.id ?? null;
export const mainLeaf = (g: Graph) => {
  const r = mainRoot(g);
  return r ? threadLeaf(g, r) : null;
};
/** True when `id` sits on the main root's reply chain. */
export const onMainThread = (g: Graph, id: string) => pathTo(g, id)[0] === mainRoot(g) && !enclosingBranch(g, id);

export function subtree(g: Graph, id: string): string[] {
  const ids = [id];
  for (let i = 0; i < ids.length; i++) for (const e of g.out.get(ids[i]) ?? []) ids.push(e.target_id);
  return ids;
}

/** Nodes inside collapsed branches. */
export function hiddenNodes(g: Graph): Set<string> {
  const hidden = new Set<string>();
  for (const e of g.edges) if (e.type === "branch" && e.collapsed) for (const id of subtree(g, e.target_id)) hidden.add(id);
  return hidden;
}

/** Approximate tokens: characters / 4. */
export const approxTokens = (chars: number) => Math.ceil(chars / 4);
