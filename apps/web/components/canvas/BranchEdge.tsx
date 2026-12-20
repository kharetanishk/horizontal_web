"use client";

import { BaseEdge, EdgeLabelRenderer, type Edge as FlowEdge, type EdgeProps } from "@xyflow/react";
import type { DoubtType } from "@nodemind/schemas";
import type { CSSProperties } from "react";
import { doubtChip } from "../../lib/doubts";
import { COL_GAP } from "../../lib/layout";

export type BranchEdgeData = { doubt: DoubtType | null; snippet: string | null };
export type BranchFlowEdge = FlowEdge<BranchEdgeData, "branch">;
export type LinkFlowEdge = FlowEdge<{ index: number }, "link">;

/** Curve from (sx,sy) to (mx,my) with horizontal tangents at both ends. */
const curve = (sx: number, sy: number, mx: number, my: number) => {
  const c = Math.max(40, Math.abs(mx - sx) / 2);
  return `C ${sx + c},${sy} ${mx - c},${my} ${mx},${my}`;
};

/**
 * Branch wire: curves into the middle of the gap before the target column, then runs
 * straight into the card's side handle. The label sits on that straight run, so it
 * stays in the gap and never covers a card.
 */
export function BranchEdge({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<BranchFlowEdge>) {
  const mx = targetX - COL_GAP / 2;
  const path = `M ${sourceX},${sourceY} ${curve(sourceX, sourceY, mx, targetY)} L ${targetX},${targetY}`;
  const color = `var(--dt-${data?.doubt ?? "free"})`;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: color, strokeWidth: 1.75, strokeDasharray: "6 5" }} />
      <EdgeLabelRenderer>
        <div className="edge-label" style={{ transform: `translate(-50%, -50%) translate(${mx}px, ${targetY}px)`, "--dt": color } as CSSProperties}>
          <b>{doubtChip(data?.doubt ?? null)}</b>
          {data?.snippet && <span>“{data.snippet}”</span>}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

/** Link wire: a short straight stub out of the source (carrying the order badge), then a curve into the target. */
export function LinkEdge({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<LinkFlowEdge>) {
  const sx = sourceX + 30;
  const tx = targetX - 16;
  const path = `M ${sourceX},${sourceY} L ${sx},${sourceY} ${curve(sx, sourceY, tx, targetY)} L ${targetX},${targetY}`;
  return (
    <>
      <BaseEdge id={id} path={path} className="link-path" />
      <EdgeLabelRenderer>
        <div className="link-label" title={`Link ${data?.index ?? ""}`}
          style={{ transform: `translate(-50%, -50%) translate(${sourceX + 22}px, ${sourceY}px)` }}>
          {data?.index ?? ""}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
