"use client";

import { Handle, Position, type Node as FlowNode, type NodeProps } from "@xyflow/react";
import type { DoubtType, Edge } from "@nodemind/schemas";
import { memo, useLayoutEffect, useRef, type CSSProperties } from "react";
import { doubtChip, doubtPrompt } from "../../lib/doubts";
import { displayContent, useCanvas } from "../../lib/store";
import { Icon } from "../ui";
import { Markdown } from "./Markdown";

export type HiddenBranch = { edgeId: string; summary: string | null; count: number; doubt: DoubtType | null };
export type MessageData = {
  /** Doubt type of the branch this node sits in (null on the main thread). */
  branchType: DoubtType | null;
  /** The branch edge pointing at this node, when it starts a branch. */
  rootEdge: Edge | null;
  /** Branch edge to merge from this node's footer (complete AI leaf of a branch). */
  mergeEdgeId: string | null;
  hidden: HiddenBranch[];
};
export type MessageFlowNode = FlowNode<MessageData, "message">;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const MessageNode = memo(function MessageNode({ id, data, selected }: NodeProps<MessageFlowNode>) {
  const node = useCanvas((s) => s.nodes[id]);
  const text = useCanvas((s) => (s.nodes[id] ? displayContent(s.nodes[id], s.live) : ""));
  const { setHeight, retry, setAsk, setMerge, setCollapsed } = useCanvas.getState();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => setHeight(id, Math.ceil(el.offsetHeight));
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, setHeight]);

  if (!node) return null;
  const isUser = node.type === "user_message";
  const { rootEdge, branchType } = data;
  const anchor = rootEdge?.anchor;
  const style = { "--dt": `var(--dt-${branchType ?? "main"})` } as CSSProperties;

  const askWhole = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAsk({ nodeId: id, text: null, expected: 0, x: r.left + r.width / 2, top: r.top, bottom: r.bottom });
  };

  return (
    <div
      ref={ref}
      className={[
        "msg",
        isUser ? "msg-user" : "msg-ai",
        branchType && "msg-branch",
        node.status === "error" && "msg-error",
        selected && "is-selected",
      ].filter(Boolean).join(" ")}
      style={style}
      data-node-id={id}
    >
      <Handle type="target" position={Position.Top} id="t" className="h" isConnectable={false} />
      <Handle type="target" position={Position.Left} id="l" className="h h-side" isConnectable={false} />

      <div className="msg-head">
        <span className={`who ${isUser ? "who-user" : "who-ai"}`} aria-hidden="true">{isUser ? "Y" : "n"}</span>
        <span className="msg-label">{isUser ? "You" : "nodemind"}</span>
        {rootEdge && <span className="chip chip-dt">{doubtChip(rootEdge.doubt_type)}</span>}
        {rootEdge?.merge_summary && <span className="chip chip-merged"><Icon name="check" size={11} /> Merged</span>}
        <span className="spacer" />
        {rootEdge && (
          <>
            <button className="icon-btn nodrag" title="Collapse branch" aria-label="Collapse branch"
              onClick={(e) => { e.stopPropagation(); void setCollapsed(rootEdge.id, true); }}>
              <Icon name="collapse" size={14} />
            </button>
            <button className="btn btn-ghost btn-xs nodrag" onClick={(e) => { e.stopPropagation(); setMerge(rootEdge.id); }}>
              <Icon name="merge" size={13} /> Merge
            </button>
          </>
        )}
      </div>

      {anchor && anchor.kind !== "none" && <blockquote className="msg-anchor">{clip(anchor.text, 180)}</blockquote>}
      {rootEdge?.merge_summary && <p className="merged-line"><span>Summary</span> {rootEdge.merge_summary}</p>}

      {isUser ? (
        <div className="msg-body user-text">
          {text ? <Markdown text={text} /> : <p className="muted-italic">{doubtPrompt(rootEdge?.doubt_type ?? null) || "…"}</p>}
        </div>
      ) : (
        <div
          className={`msg-body md nodrag nopan ${node.status === "streaming" ? "md-streaming" : ""}`}
          data-ai-body={node.status === "complete" ? id : undefined}
        >
          {node.status === "streaming" && !text ? (
            <p className="thinking">Thinking<span className="caret" /></p>
          ) : (
            <Markdown text={text} />
          )}
          {node.status === "complete" && node.error_code === "truncated" && (
            <p className="note-warn">This answer was cut off at the length limit.</p>
          )}
        </div>
      )}

      {!isUser && node.status === "error" && (
        <div className="msg-errorbar" role="alert">
          <span>Answer interrupted{node.error_code && node.error_code !== "interrupted" ? ` (${node.error_code.replace(/_/g, " ")})` : ""}.</span>
          <button className="btn btn-secondary btn-xs nodrag" onClick={(e) => { e.stopPropagation(); retry(id); }}>
            <Icon name="retry" size={13} /> Retry
          </button>
        </div>
      )}

      {!isUser && node.status === "complete" && (
        <div className="msg-foot">
          <button className="btn btn-ghost btn-xs nodrag" onClick={(e) => { e.stopPropagation(); askWhole(e); }}>
            <Icon name="branch" size={13} /> Ask about this
          </button>
          <span className="foot-hint">or highlight text</span>
          <span className="spacer" />
          {data.mergeEdgeId && (
            <button className="btn btn-merge btn-xs nodrag" onClick={(e) => { e.stopPropagation(); setMerge(data.mergeEdgeId); }}>
              <Icon name="merge" size={13} /> Merge back
            </button>
          )}
        </div>
      )}

      {data.hidden.length > 0 && (
        <div className="pills">
          {data.hidden.map((h) => (
            <button key={h.edgeId} className="pill nodrag" style={{ "--dt": `var(--dt-${h.doubt ?? "free"})` } as CSSProperties}
              title="Expand branch" onClick={(e) => { e.stopPropagation(); void setCollapsed(h.edgeId, false); }}>
              <span aria-hidden="true">↳</span>
              {h.summary ? <><b>merged:</b> {clip(h.summary, 90)}</> : <>{doubtChip(h.doubt)} · {h.count} {h.count === 1 ? "node" : "nodes"} hidden</>}
            </button>
          ))}
        </div>
      )}

      <Handle type="source" position={Position.Bottom} id="b" className="h" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="h h-side" isConnectable={false} />
    </div>
  );
});
