import type { Edge, Node } from "@nodemind/schemas";

export type Graph = {
  nodes: Record<string, Node>;
  /** Creation order. */
  edges: Edge[];
  incoming: Map<string, Edge>;
  out: Map<string, Edge[]>;
  roots: Node[];
};

const byCreated = <T extends { created_at: string; id: string }>(a: T, b: T) =>
  a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1;

export function buildGraph(nodes: Record<string, Node>, edges: Record<string, Edge>): Graph {
  const list = Object.values(edges).sort(byCreated);
  const incoming = new Map<string, Edge>();
  const out = new Map<string, Edge[]>();
  for (const e of list) {
    incoming.set(e.target_id, e);
    out.set(e.source_id, [...(out.get(e.source_id) ?? []), e]);
  }
  const roots = Object.values(nodes).filter((n) => !incoming.has(n.id)).sort(byCreated);
  return { nodes, edges: list, incoming, out, roots };
}

export const replyChild = (g: Graph, id: string) => g.out.get(id)?.find((e) => e.type === "reply")?.target_id;

/** Follow reply edges down to the end of the thread. */
export function threadLeaf(g: Graph, id: string): string {
  for (let next = replyChild(g, id); next; next = replyChild(g, id)) id = next;
  return id;
}

/** Node ids from the root down to `id`. */
export function pathTo(g: Graph, id: string): string[] {
  const path = [id];
  for (let e = g.incoming.get(id); e; e = g.incoming.get(e.source_id)) path.unshift(e.source_id);
  return path;
}

/** The nearest branch edge above `id` (inclusive), or null on the main thread. */
export function enclosingBranch(g: Graph, id: string): Edge | null {
  for (let e = g.incoming.get(id); e; e = g.incoming.get(e.source_id)) if (e.type === "branch") return e;
  return null;
}

export const mainLeaf = (g: Graph) => (g.roots[0] ? threadLeaf(g, g.roots[0].id) : null);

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
