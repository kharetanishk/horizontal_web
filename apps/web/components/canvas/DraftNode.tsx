"use client";

import { Handle, Position, type Node as FlowNode, type NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef } from "react";
import { snippet } from "../../lib/doubts";
import { useCanvas } from "../../lib/store";
import { Icon, Spinner } from "../ui";

export type DraftFlowNode = FlowNode<Record<string, never>, "draft">;


/** Client-only "Linked question" card. Wires dropped on it add links; Send turns it into real nodes. */
export const DraftNode = memo(function DraftNode({ id }: NodeProps<DraftFlowNode>) {
  const d = useCanvas((s) => s.drafts[id]);
  const nodes = useCanvas((s) => s.nodes);
  const sending = useCanvas((s) => s.sending);
  const active = useCanvas((s) => s.activeDraft === id);
  const { setDraftText, removeDraft, removeLink, sendDraft, setActiveDraft, select } = useCanvas.getState();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (d?.shakeAt) {
      ref.current?.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-7px)" }, { transform: "translateX(6px)" }, { transform: "translateX(-3px)" }, { transform: "translateX(0)" }],
        { duration: 320, easing: "ease-out" },
      );
    }
  }, [d?.shakeAt]);

  if (!d) return null;
  const content = d.text.trim();
  const canSend = !!content && content.length <= 8000 && d.links.length > 0 && !sending;

  return (
    <div
      ref={ref}
      className={`draft ${active ? "is-active" : ""}`}
      onPointerDownCapture={() => !active && setActiveDraft(id)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          removeDraft(id);
        }
      }}
      role="group"
      aria-label="Linked question draft"
    >
      <Handle type="target" position={Position.Left} id="in" className="draft-in" title="Drop a wire here to link" />
      <div className="draft-head" title="Drag to move">
        <Icon name="link" size={14} />
        <span className="draft-title">Linked question</span>
        <span className="chip chip-link">{d.links.length}</span>
        <span className="spacer" />
        <button className="icon-btn nodrag" aria-label="Discard linked question" title="Discard (Esc)" onClick={() => removeDraft(id)}>
          <Icon name="x" size={14} />
        </button>
      </div>

      {d.links.length > 0 ? (
        <ul className="draft-links">
          {d.links.map((l, i) => (
            <li key={l} className="link-chip">
              <button className="link-chip-main nodrag" title="Show this message" onClick={() => select(l, true)}>
                <b>{i + 1}</b>
                <span>{nodes[l]?.type === "user_message" ? "You: " : ""}{snippet(nodes[l]?.content ?? "", 60) || "…"}</span>
              </button>
              <button className="link-chip-x nodrag" aria-label={`Remove link ${i + 1}`} onClick={() => removeLink(id, l)}>
                <Icon name="x" size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="draft-empty">Drag a wire from any message’s ● onto this card.</p>
      )}

      <textarea
        className="draft-input nodrag nowheel"
        autoFocus
        rows={3}
        value={d.text}
        maxLength={8000}
        placeholder="Ask about the linked nodes…"
        aria-label="Question about the linked nodes"
        onChange={(e) => setDraftText(id, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (canSend) void sendDraft(id);
          }
        }}
      />
      <div className="draft-foot">
        <span className="draft-hint">Drop more wires here · max 10</span>
        <span className="spacer" />
        <button className="btn btn-ghost btn-xs nodrag" onClick={() => removeDraft(id)}>Cancel</button>
        <button className="btn btn-link btn-xs nodrag" disabled={!canSend} onClick={() => void sendDraft(id)}>
          {sending ? <Spinner /> : <Icon name="send" size={13} />} Ask
        </button>
      </div>
    </div>
  );
});
