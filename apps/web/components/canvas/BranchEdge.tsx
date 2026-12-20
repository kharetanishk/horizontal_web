"use client";

import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge as FlowEdge, type EdgeProps } from "@xyflow/react";
import type { DoubtType } from "@nodemind/schemas";
import type { CSSProperties } from "react";
import { doubtChip } from "../../lib/doubts";

export type BranchEdgeData = { doubt: DoubtType | null; snippet: string | null };
export type BranchFlowEdge = FlowEdge<BranchEdgeData, "branch">;

export function BranchEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps<BranchFlowEdge>) {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const color = `var(--dt-${data?.doubt ?? "free"})`;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: color, strokeWidth: 1.75, strokeDasharray: "6 5" }} />
      <EdgeLabelRenderer>
        <div
          className="edge-label"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, "--dt": color } as CSSProperties}
        >
          <b>{doubtChip(data?.doubt ?? null)}</b>
          {data?.snippet && <span>“{data.snippet}”</span>}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
