export const NODE_W = 420;
export const COL_GAP = 200;
export const ROW_GAP = 40;

export type LayoutNode = { id: string; height: number };
export type LayoutEdge = { source: string; target: string; type: "reply" | "branch" | "link" };
export type Point = { x: number; y: number };

/**
 * Tree layout. A reply child stacks below its parent in the same column; a branch
 * child starts a new column to the right, at its parent's y. Each column tracks its
 * lowest used y, so a chain that would overlap is pushed down. A linked question
 * (only link edges in) starts right of its rightmost source, at the lowest source's y,
 * after every plain thread is placed. Nodes and edges must come in creation order.
 */
export function layout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Point> {
  const height = new Map(nodes.map((n) => [n.id, n.height]));
  const reply = new Map<string, string>();
  const branches = new Map<string, string[]>();
  const links = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!height.has(e.source) || !height.has(e.target)) continue;
    if (e.type === "link") {
      links.set(e.target, [...(links.get(e.target) ?? []), e.source]);
      continue;
    }
    if (hasParent.has(e.target)) continue;
    hasParent.add(e.target);
    if (e.type === "reply" && !reply.has(e.source)) reply.set(e.source, e.target);
    else branches.set(e.source, [...(branches.get(e.source) ?? []), e.target]);
  }

  const pos = new Map<string, Point>();
  const colOf = new Map<string, number>();
  const bottom: number[] = [];
  const place = (start: string, col: number, wantY: number) => {
    let y = Math.max(wantY, bottom[col] ?? 0);
    for (let id: string | undefined = start; id && !pos.has(id); id = reply.get(id)) {
      pos.set(id, { x: col * (NODE_W + COL_GAP), y });
      colOf.set(id, col);
      for (const b of branches.get(id) ?? []) place(b, col + 1, y);
      y += height.get(id)! + ROW_GAP;
    }
    bottom[col] = y;
  };
  const roots = nodes.filter((n) => !hasParent.has(n.id));
  for (const n of roots) if (!links.has(n.id)) place(n.id, 0, 0);
  for (const n of roots) {
    const srcs = (links.get(n.id) ?? []).filter((s) => pos.has(s));
    if (!links.has(n.id)) continue;
    const col = srcs.length ? Math.max(...srcs.map((s) => colOf.get(s)!)) + 1 : 1;
    const y = srcs.length ? Math.max(...srcs.map((s) => pos.get(s)!.y)) : 0;
    place(n.id, col, y);
  }
  return pos;
}
