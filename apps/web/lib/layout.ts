export const NODE_W = 420;
export const COL_GAP = 160;
export const ROW_GAP = 40;

export type LayoutNode = { id: string; height: number };
export type LayoutEdge = { source: string; target: string; type: "reply" | "branch" };
export type Point = { x: number; y: number };

/**
 * Tree layout. A reply child stacks below its parent in the same column; a branch
 * child starts a new column to the right, at its parent's y. Each column tracks its
 * lowest used y, so a chain that would overlap is pushed down. Edges must come in
 * creation order (sibling branches stack in that order).
 */
export function layout(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Point> {
  const height = new Map(nodes.map((n) => [n.id, n.height]));
  const reply = new Map<string, string>();
  const branches = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const e of edges) {
    if (!height.has(e.source) || !height.has(e.target) || hasParent.has(e.target)) continue;
    hasParent.add(e.target);
    if (e.type === "reply" && !reply.has(e.source)) reply.set(e.source, e.target);
    else branches.set(e.source, [...(branches.get(e.source) ?? []), e.target]);
  }

  const pos = new Map<string, Point>();
  const bottom: number[] = [];
  const place = (start: string, col: number, wantY: number) => {
    let y = Math.max(wantY, bottom[col] ?? 0);
    for (let id: string | undefined = start; id && !pos.has(id); id = reply.get(id)) {
      pos.set(id, { x: col * (NODE_W + COL_GAP), y });
      for (const b of branches.get(id) ?? []) place(b, col + 1, y);
      y += height.get(id)! + ROW_GAP;
    }
    bottom[col] = y;
  };
  for (const n of nodes) if (!hasParent.has(n.id)) place(n.id, 0, 0);
  return pos;
}
