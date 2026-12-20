"use client";

import { Handle, Position, type Node as FlowNode, type NodeProps } from "@xyflow/react";
import type { DoubtType } from "@nodemind/schemas";
import type { Edge } from "../../lib/types";
import { memo, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { NODE_W } from "../../lib/layout";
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
  /** 1-based position in the link selection, 0 when not picked. */
  linkIndex: number;
  /** Sources of a linked question, in link order. */
  links: { id: string; snippet: string }[];
  /** Show the one-time "drag to link" tip next to this node's handle. */
  coach: boolean;
};
export type MessageFlowNode = FlowNode<MessageData, "message">;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const MessageNode = memo(function MessageNode({ id, data, selected, positionAbsoluteX, positionAbsoluteY }: NodeProps<MessageFlowNode>) {
  const node = useCanvas((s) => s.nodes[id]);
  const text = useCanvas((s) => (s.nodes[id] ? displayContent(s.nodes[id], s.live) : ""));
  const { setHeight, retry, setAsk, setMerge, setCollapsed, toggleLink, select, dismissCoach } = useCanvas.getState();
  const [expanded, setExpanded] = useState(false);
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

  const complete = node.status === "complete";
  const long = complete && (text.length > 1800 || (text.match(/\n/g)?.length ?? 0) > 45);
  const linkHere = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleLink(id, { x: positionAbsoluteX + NODE_W + 96, y: positionAbsoluteY });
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
        data.linkIndex > 0 && "is-linking",
        data.links.length > 0 && "msg-linked",
      ].filter(Boolean).join(" ")}
      style={style}
      data-node-id={id}
    >
      <Handle type="target" position={Position.Top} id="t" className="h" isConnectable={false} />
      <Handle type="target" position={Position.Left} id="l" className="h h-side" isConnectable={false} />

      {data.linkIndex > 0 && <span className="link-badge" aria-label={`Linked #${data.linkIndex}`}>{data.linkIndex}</span>}
      <div className="msg-head">
        <div className="msg-title">
          <span className={`who ${isUser ? "who-user" : "who-ai"}`} aria-hidden="true">{isUser ? "Y" : "n"}</span>
          <span className="msg-label">{isUser ? "You" : "nodemind"}</span>
          {rootEdge && <span className="chip chip-dt">{doubtChip(rootEdge.doubt_type)}</span>}
          {rootEdge?.merge_summary && <span className="chip chip-merged"><Icon name="check" size={11} /> Merged</span>}
          {data.links.length > 0 && <span className="chip chip-link"><Icon name="link" size={11} /> Linked · {data.links.length}</span>}
        </div>
        <div className="msg-actions">
          {complete && (
            <button className={`icon-btn sm nodrag ${data.linkIndex ? "on-link" : ""}`} aria-pressed={data.linkIndex > 0}
              aria-label={data.linkIndex ? "Remove from linked question" : "Add to a linked question"}
              title={data.linkIndex ? "Remove from linked question" : "Add to a linked question (or drag the ● wire)"} onClick={linkHere}>
              <Icon name="link" size={14} />
            </button>
          )}
          {rootEdge && (
            <>
              <button className="icon-btn sm nodrag" title="Collapse branch" aria-label="Collapse branch"
                onClick={(e) => { e.stopPropagation(); void setCollapsed(rootEdge.id, true); }}>
                <Icon name="collapse" size={14} />
              </button>
              <button className="icon-btn sm nodrag" title="Merge branch back" aria-label="Merge branch back"
                onClick={(e) => { e.stopPropagation(); setMerge(rootEdge.id); }}>
                <Icon name="merge" size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {data.links.length > 0 && (
        <div className="link-sources">
          {data.links.map((l, i) => (
            <button key={l.id} className="link-src nodrag" title="Show this message"
              onClick={(e) => { e.stopPropagation(); select(l.id, true); }}>
              <b>{i + 1}</b><span>{l.snippet || "…"}</span>
            </button>
          ))}
        </div>
      )}
      {anchor && anchor.kind !== "none" && <blockquote className="msg-anchor">{clip(anchor.text, 180)}</blockquote>}
      {rootEdge?.merge_summary && <p className="merged-line"><span>Summary</span> {rootEdge.merge_summary}</p>}

      {isUser ? (
        <div className={`msg-body user-text ${long && !expanded ? "clamped" : ""}`}>
          {text ? <Markdown text={text} /> : <p className="muted-italic">{doubtPrompt(rootEdge?.doubt_type ?? null) || "…"}</p>}
        </div>
      ) : (
        <div
          className={`msg-body md nodrag nopan ${node.status === "streaming" ? "md-streaming" : ""} ${long && !expanded ? "clamped" : ""}`}
          data-ai-body={complete ? id : undefined}
        >
          {node.status === "streaming" && !text ? (
            <p className="thinking">Thinking<span className="caret" /></p>
          ) : (
            <Markdown text={text} />
          )}
          {complete && node.error_code === "truncated" && (
            <p className="note-warn">This answer was cut off at the length limit.</p>
          )}
        </div>
      )}
      {long && (
        <button className="show-more nodrag" aria-expanded={expanded} onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}>
          {expanded ? "Show less" : "Show more"}
        </button>
      )}

      {!isUser && node.status === "error" && (
        <div className="msg-errorbar" role="alert">
          <span>Answer interrupted{node.error_code && node.error_code !== "interrupted" ? ` (${node.error_code.replace(/_/g, " ")})` : ""}.</span>
          <button className="btn btn-secondary btn-xs nodrag" onClick={(e) => { e.stopPropagation(); retry(id); }}>
            <Icon name="retry" size={13} /> Retry
          </button>
        </div>
      )}

      {!isUser && complete && (
        <div className="msg-foot">
          <button className="btn btn-ghost btn-xs nodrag" onClick={(e) => { e.stopPropagation(); askWhole(e); }}>
            <Icon name="branch" size={13} /> Ask about this
          </button>
          {!data.mergeEdgeId && <span className="foot-hint">or highlight text</span>}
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
      <Handle type="source" position={Position.Right} id="link" isConnectable={complete}
        className={`link-handle ${complete ? "" : "off"}`} title="Drag to link" aria-label="Drag to link this message into a new question" />
      {data.coach && (
        <div className="coach nodrag" role="note">
          Drag from <span className="coach-dot" aria-hidden="true" /> to link nodes into a new question
          <button className="icon-btn sm" aria-label="Dismiss tip" onClick={(e) => { e.stopPropagation(); dismissCoach(); }}>
            <Icon name="x" size={12} />
          </button>
        </div>
      )}
    </div>
  );
});
