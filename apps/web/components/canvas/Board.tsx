"use client";

import { Background, BackgroundVariant, ConnectionLineType, Controls, Panel, ReactFlow, useReactFlow, type Edge as FlowEdge, type OnConnectEnd } from "@xyflow/react";
import type { Node } from "@nodemind/schemas";
import { useEffect, useMemo, useState } from "react";
import { buildGraph, enclosingBranch, hiddenNodes, mainLeaf, onMainThread, replyChild, subtree } from "../../lib/graph";
import { NODE_W, layout } from "../../lib/layout";
import { useCanvas } from "../../lib/store";
import { toast } from "../../lib/toast";
import { snippet } from "../../lib/doubts";
import { DraftNode, type DraftFlowNode } from "./DraftNode";
import { Icon } from "../ui";
import { BranchEdge, LinkEdge, type BranchFlowEdge, type LinkFlowEdge } from "./BranchEdge";
import { MessageNode, type MessageFlowNode } from "./MessageNode";

const nodeTypes = { message: MessageNode, draft: DraftNode };
const edgeTypes = { branch: BranchEdge, link: LinkEdge };
const estimate = (n: Node) => 96 + Math.ceil(n.content.length / 52) * 26;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Board() {
  const nodes = useCanvas((s) => s.nodes);
  const edges = useCanvas((s) => s.edges);
  const heights = useCanvas((s) => s.heights);
  const selectedId = useCanvas((s) => s.selectedId);
  const focusId = useCanvas((s) => s.focusId);
  const drafts = useCanvas((s) => s.drafts);
  const activeDraft = useCanvas((s) => s.activeDraft);
  const coachSeen = useCanvas((s) => s.coachSeen);
  const { select, clearFocus, setAsk, toggleLink, moveDraft, addLink, createDraft, dismissCoach } = useCanvas.getState();
  const linkSel = useMemo(() => (activeDraft && drafts[activeDraft]?.links) || [], [activeDraft, drafts]);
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

  const coachId = useMemo(() => {
    if (coachSeen) return null;
    const done = visible.filter((n) => n.status === "complete");
    return done.length >= 2 ? (done.find((n) => n.type === "ai_message") ?? done[0]).id : null;
  }, [coachSeen, visible]);

  const flowNodes = useMemo<(MessageFlowNode | DraftFlowNode)[]>(
    () => [...visible.map((n): MessageFlowNode => {
      const inc = g.incoming.get(n.id);
      const branch = enclosingBranch(g, n.id);
      return {
        id: n.id,
        type: "message",
        position: positions.get(n.id) ?? { x: 0, y: 0 },
        selected: n.id === selectedId,
        style: { width: NODE_W },
        zIndex: n.id === coachId ? 10 : 0,
        ariaLabel: `${n.type === "user_message" ? "Your question" : "Answer"}: ${clip(n.content, 80)}`,
        data: {
          branchType: branch ? (branch.doubt_type ?? "free") : null,
          rootEdge: inc?.type === "branch" ? inc : null,
          mergeEdgeId: branch && n.type === "ai_message" && n.status === "complete" && !replyChild(g, n.id) ? branch.id : null,
          linkIndex: linkSel.indexOf(n.id) + 1,
          coach: n.id === coachId,
          links: (g.links.get(n.id) ?? []).map((e) => ({ id: e.source_id, snippet: snippet(nodes[e.source_id]?.content ?? "", 60) })),
          hidden: (g.out.get(n.id) ?? [])
            .filter((e) => e.type === "branch" && e.collapsed)
            .map((e) => ({ edgeId: e.id, summary: e.merge_summary, count: subtree(g, e.target_id).length, doubt: e.doubt_type })),
        },
      };
    }),
    ...Object.values(drafts).map((d): DraftFlowNode => ({
      id: d.id, type: "draft", position: { x: d.x, y: d.y }, draggable: true, dragHandle: ".draft-head",
      style: { width: 380 }, zIndex: 5, data: {},
    }))],
    [visible, g, positions, selectedId, linkSel, nodes, coachId, drafts],
  );

  const flowEdges = useMemo<(FlowEdge | BranchFlowEdge | LinkFlowEdge)[]>(
    () => [...g.edges
      .filter((e) => !hidden.has(e.source_id) && !hidden.has(e.target_id) && nodes[e.source_id] && nodes[e.target_id])
      .map((e) => e.type === "reply"
        ? { id: e.id, source: e.source_id, target: e.target_id, sourceHandle: "b", targetHandle: "t", type: "straight", className: "edge-reply" }
        : e.type === "link"
        ? {
            id: e.id, source: e.source_id, target: e.target_id, sourceHandle: "link", targetHandle: "l", type: "link",
            data: { index: (g.links.get(e.target_id) ?? []).indexOf(e) + 1 },
          }
        : {
            id: e.id, source: e.source_id, target: e.target_id, sourceHandle: "r", targetHandle: "l", type: "branch",
            data: { doubt: e.doubt_type, snippet: e.anchor && e.anchor.kind !== "none" ? clip(e.anchor.text, 36) : null },
          }),
    ...Object.values(drafts).flatMap((d) => d.links.filter((l) => nodes[l] && !hidden.has(l)).map((l): LinkFlowEdge => ({
      id: `${d.id}:${l}`, source: l, target: d.id, sourceHandle: "link", targetHandle: "in", type: "link",
      data: { index: d.links.indexOf(l) + 1 },
    })))],
    [g, hidden, nodes, drafts],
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useCanvas.getState();
      const typing = (e.target as HTMLElement)?.closest?.("input, textarea");
      if (e.key === "Escape" && !typing && !s.ask && !s.mergeEdgeId && s.activeDraft) s.removeDraft(s.activeDraft);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Wire dropped: onto a draft adds a link; onto another message drafts a question linking both; onto the pane drafts one there. */
  const onConnectEnd: OnConnectEnd = (event, state) => {
    const from = state.fromNode?.id;
    if (!from || !nodes[from]) return;
    const pt = "changedTouches" in event ? event.changedTouches[0] : event;
    const toId = document.elementFromPoint(pt.clientX, pt.clientY)?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
    if (toId && drafts[toId]) return addLink(toId, from);
    if (toId === from) return;
    if (toId && nodes[toId]) {
      if (nodes[toId].status !== "complete") return void toast("Only finished messages can be linked.", "info");
      const a = positions.get(from) ?? { x: 0, y: 0 };
      const b = positions.get(toId) ?? a;
      return createDraft({ x: Math.max(a.x, b.x) + NODE_W + 96, y: Math.max(a.y, b.y) }, [from, toId]);
    }
    const p = rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY });
    createDraft({ x: p.x + 8, y: p.y - 30 }, [from]);
  };

  const offMain = selectedId && nodes[selectedId] && !hidden.has(selectedId) ? !onMainThread(g, selectedId) : false;

  return (
    <div
      className="board"
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (e.key === "Enter" && el.classList.contains("react-flow__node") && el.dataset.id) {
          const p = positions.get(el.dataset.id);
          if (!p) return;
          if (e.metaKey || e.ctrlKey || e.shiftKey) toggleLink(el.dataset.id, { x: p.x + NODE_W + 96, y: p.y });
          else select(el.dataset.id);
        }
      }}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        elementsSelectable={false}
        nodesFocusable
        panOnScroll
        minZoom={0.15}
        maxZoom={1.6}
        defaultViewport={{ x: 80, y: 40, zoom: 1 }}
        onInit={() => setReady(true)}
        nodesConnectable
        connectionRadius={28}
        connectionLineType={ConnectionLineType.Bezier}
        connectionLineStyle={{ stroke: "var(--link)", strokeWidth: 2, strokeDasharray: "2 6", strokeLinecap: "round" }}
        isValidConnection={(c) => !!useCanvas.getState().drafts[c.target]}
        onConnectStart={() => !coachSeen && dismissCoach()}
        onConnectEnd={onConnectEnd}
        onNodesChange={(changes) => {
          for (const id of Object.keys(drafts))
            for (const c of changes.getForNode(id)) if (c.type === "position" && c.position) moveDraft(id, c.position);
        }}
        onNodeClick={(e, n) => {
          if (n.type === "draft") return;
          if (e.metaKey || e.ctrlKey || e.shiftKey) toggleLink(n.id, { x: n.position.x + NODE_W + 96, y: n.position.y });
          else select(n.id);
        }}
        onMoveStart={(e) => e && setAsk(null)}
        onPaneClick={() => setAsk(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--grid)" />
        <Controls showInteractive={false} position="bottom-left" />
        {offMain && (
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
