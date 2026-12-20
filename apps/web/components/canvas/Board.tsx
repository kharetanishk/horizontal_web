"use client";

import { Background, BackgroundVariant, Controls, Panel, ReactFlow, useReactFlow, type Edge as FlowEdge } from "@xyflow/react";
import type { Node } from "@nodemind/schemas";
import { useEffect, useMemo, useState } from "react";
import { buildGraph, enclosingBranch, hiddenNodes, mainLeaf, replyChild, subtree } from "../../lib/graph";
import { NODE_W, layout } from "../../lib/layout";
import { useCanvas } from "../../lib/store";
import { Icon } from "../ui";
import { BranchEdge, type BranchFlowEdge } from "./BranchEdge";
import { MessageNode, type MessageFlowNode } from "./MessageNode";

const nodeTypes = { message: MessageNode };
const edgeTypes = { branch: BranchEdge };
const estimate = (n: Node) => 96 + Math.ceil(n.content.length / 52) * 26;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Board() {
  const nodes = useCanvas((s) => s.nodes);
  const edges = useCanvas((s) => s.edges);
  const heights = useCanvas((s) => s.heights);
  const selectedId = useCanvas((s) => s.selectedId);
  const focusId = useCanvas((s) => s.focusId);
  const { select, clearFocus, setAsk } = useCanvas.getState();
  const rf = useReactFlow();
  const [ready, setReady] = useState(false);

  const g = useMemo(() => buildGraph(nodes, edges), [nodes, edges]);
  const hidden = useMemo(() => hiddenNodes(g), [g]);
  const visible = useMemo(
    () => Object.values(nodes).filter((n) => !hidden.has(n.id)).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)),
    [nodes, hidden],
  );
  const heightOf = (n: Node) => heights[n.id] ?? estimate(n);
  const positions = useMemo(
    () => layout(
      visible.map((n) => ({ id: n.id, height: heights[n.id] ?? estimate(n) })),
      g.edges.map((e) => ({ source: e.source_id, target: e.target_id, type: e.type })),
    ),
    [visible, heights, g],
  );

  const flowNodes = useMemo<MessageFlowNode[]>(
    () => visible.map((n) => {
      const inc = g.incoming.get(n.id);
      const branch = enclosingBranch(g, n.id);
      return {
        id: n.id,
        type: "message",
        position: positions.get(n.id) ?? { x: 0, y: 0 },
        selected: n.id === selectedId,
        style: { width: NODE_W },
        ariaLabel: `${n.type === "user_message" ? "Your question" : "Answer"}: ${clip(n.content, 80)}`,
        data: {
          branchType: branch ? (branch.doubt_type ?? "free") : null,
          rootEdge: inc?.type === "branch" ? inc : null,
          mergeEdgeId: branch && n.type === "ai_message" && n.status === "complete" && !replyChild(g, n.id) ? branch.id : null,
          hidden: (g.out.get(n.id) ?? [])
            .filter((e) => e.type === "branch" && e.collapsed)
            .map((e) => ({ edgeId: e.id, summary: e.merge_summary, count: subtree(g, e.target_id).length, doubt: e.doubt_type })),
        },
      };
    }),
    [visible, g, positions, selectedId],
  );

  const flowEdges = useMemo<(FlowEdge | BranchFlowEdge)[]>(
    () => g.edges
      .filter((e) => !hidden.has(e.source_id) && !hidden.has(e.target_id) && nodes[e.source_id] && nodes[e.target_id])
      .map((e) => e.type === "reply"
        ? { id: e.id, source: e.source_id, target: e.target_id, sourceHandle: "b", targetHandle: "t", type: "straight", className: "edge-reply" }
        : {
            id: e.id, source: e.source_id, target: e.target_id, sourceHandle: "r", targetHandle: "l", type: "branch",
            data: { doubt: e.doubt_type, snippet: e.anchor && e.anchor.kind !== "none" ? clip(e.anchor.text, 36) : null },
          }),
    [g, hidden, nodes],
  );

  useEffect(() => {
    if (!focusId || !ready || !heights[focusId]) return;
    const p = positions.get(focusId);
    const n = nodes[focusId];
    if (!p || !n) return;
    clearFocus();
    void rf.setCenter(p.x + NODE_W / 2, p.y + Math.min(heightOf(n) / 2, 180) + 90, {
      zoom: Math.max(rf.getZoom(), 0.9),
      duration: reducedMotion() ? 0 : 400,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, ready, positions]);

  const inBranch = selectedId && nodes[selectedId] && !hidden.has(selectedId) ? !!enclosingBranch(g, selectedId) : false;

  return (
    <div
      className="board"
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (e.key === "Enter" && el.classList.contains("react-flow__node") && el.dataset.id) select(el.dataset.id);
      }}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesFocusable
        panOnScroll
        minZoom={0.15}
        maxZoom={1.6}
        defaultViewport={{ x: 80, y: 40, zoom: 1 }}
        onInit={() => setReady(true)}
        onNodeClick={(_, n) => select(n.id)}
        onMoveStart={(e) => e && setAsk(null)}
        onPaneClick={() => setAsk(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--grid)" />
        <Controls showInteractive={false} position="bottom-left" />
        {inBranch && (
          <Panel position="bottom-right">
            <button className="btn btn-primary back-main" onClick={() => select(mainLeaf(g), true)}>
              <Icon name="back" size={15} /> Back to main
            </button>
          </Panel>
        )}
      </ReactFlow>
    </div>
  );
}
