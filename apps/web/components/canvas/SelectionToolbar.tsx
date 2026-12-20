"use client";

import type { DoubtType } from "@nodemind/schemas";
import { useEffect, useRef, useState } from "react";
import { findAnchor, quoteSelection } from "../../lib/anchor";
import { DOUBTS } from "../../lib/doubts";
import { useCanvas, type Ask } from "../../lib/store";
import { Icon, Spinner } from "../ui";

/** Watches text selections inside complete AI answers and opens the ask toolbar. */
function useSelectionWatcher() {
  useEffect(() => {
    const check = (e: Event) => {
      if ((e.target as HTMLElement)?.closest?.(".seltool")) return;
      const m = e as MouseEvent;
      if (m.metaKey || m.ctrlKey || (e.type === "mouseup" && m.shiftKey)) return;
      setTimeout(() => {
        const sel = window.getSelection();
        const { setAsk, ask } = useCanvas.getState();
        if (!sel || sel.isCollapsed || !sel.rangeCount) {
          if (ask?.text) setAsk(null);
          return;
        }
        const range = sel.getRangeAt(0);
        const el = (n: globalThis.Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[data-ai-body]");
        const body = el(range.startContainer);
        const text = sel.toString();
        if (!body || body !== el(range.endContainer) || !text.trim()) return;
        const before = document.createRange();
        before.selectNodeContents(body);
        before.setEnd(range.startContainer, range.startOffset);
        const nodeId = body.dataset.aiBody!;
        const raw = useCanvas.getState().nodes[nodeId]?.content ?? "";
        const ratio = before.toString().length / Math.max(1, body.textContent?.length ?? 1);
        const r = range.getBoundingClientRect();
        setAsk({ nodeId, text, expected: Math.round(ratio * raw.length), x: r.left + r.width / 2, top: r.top, bottom: r.bottom });
      }, 0);
    };
    document.addEventListener("mouseup", check);
    document.addEventListener("keyup", check);
    return () => {
      document.removeEventListener("mouseup", check);
      document.removeEventListener("keyup", check);
    };
  }, []);
}

export function SelectionToolbar() {
  useSelectionWatcher();
  const ask = useCanvas((s) => s.ask);
  if (!ask) return null;
  return <Toolbar key={`${ask.nodeId}:${ask.text}:${ask.top}`} />;
}

const W = 440;
const M = 12;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
const fit = (left: number, top: number, h: number) => ({
  left: clamp(left, M, window.innerWidth - W - M),
  top: clamp(top, 60, window.innerHeight - h - M),
});

/** Default spot: beside the source node (right, else left) so it doesn't cover it; else below/above the selection. */
function initialPos(ask: Ask, h = 190) {
  const node = document.querySelector(`[data-node-id="${CSS.escape(ask.nodeId)}"]`)?.getBoundingClientRect();
  if (node && node.right + 16 + W <= window.innerWidth - M) return fit(node.right + 16, ask.top - 24, h);
  if (node && node.left - 16 - W >= M) return fit(node.left - 16 - W, ask.top - 24, h);
  if (ask.bottom + 10 + h <= window.innerHeight - M) return fit(ask.x - W / 2, ask.bottom + 10, h);
  return fit(ask.x - W / 2, ask.top - 10 - h, h);
}

function Toolbar() {
  const ask = useCanvas((s) => s.ask)!;
  const sending = useCanvas((s) => s.sending);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(() => initialPos(ask));
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button:not(.drag-handle)")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ...pos };
  };
  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setPos(fit(d.left + e.clientX - d.x, d.top + e.clientY - d.y, ref.current?.offsetHeight ?? 190));
  };
  const onDragEnd = () => (drag.current = null);
  const nudge = (dx: number, dy: number) => setPos((p) => fit(p.left + dx, p.top + dy, ref.current?.offsetHeight ?? 190));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && useCanvas.getState().setAsk(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = async (doubt: DoubtType) => {
    const question = doubt === "free" ? q.trim() : "";
    if (doubt === "free" && !question) return;
    const raw = useCanvas.getState().nodes[ask.nodeId]?.content ?? "";
    const anchor = ask.text ? findAnchor(raw, ask.text, ask.expected) : null;
    const content = ask.text && !anchor ? quoteSelection(ask.text, question) : question;
    const ok = await useCanvas.getState().send({
      parentId: ask.nodeId, edge: "branch", doubtType: doubt, anchor: anchor ?? { kind: "none" }, content: content.slice(0, 8000),
    });
    if (ok) window.getSelection()?.removeAllRanges();
  };

  const snippet = ask.text ? ask.text.trim().replace(/\s+/g, " ") : null;

  return (
    <div
      ref={ref}
      className="seltool"
      style={{ left: pos.left, top: pos.top }}
      role="dialog"
      aria-label="Ask about the selection"
      onMouseDown={(e) => (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}
    >
      <div
        className="seltool-quote"
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
        title="Drag to move"
      >
        <button className="icon-btn drag-handle" aria-label="Move (arrow keys)" title="Drag to move, or use arrow keys"
          onKeyDown={(e) => {
            const step = e.shiftKey ? 40 : 10;
            const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            if (d) { e.preventDefault(); nudge(d[0], d[1]); }
          }}>
          <Icon name="move" size={13} />
        </button>
        <Icon name="branch" size={13} />
        <span>{snippet ? `“${snippet.length > 80 ? `${snippet.slice(0, 79)}…` : snippet}”` : "The whole answer"}</span>
        <button className="icon-btn" aria-label="Close" onClick={() => useCanvas.getState().setAsk(null)}><Icon name="x" size={13} /></button>
      </div>
      <div className="seltool-actions">
        {DOUBTS.map((d) => (
          <button key={d.type} className="qa" style={{ "--dt": `var(--dt-${d.type})` } as React.CSSProperties}
            disabled={sending} onClick={() => void go(d.type)}>
            {d.action}
          </button>
        ))}
      </div>
      <form className="seltool-ask" onSubmit={(e) => { e.preventDefault(); void go("free"); }}>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Or ask your own question…"
          aria-label="Your question"
          maxLength={8000}
          autoFocus={!ask.text}
        />
        <button className="send send-sm" aria-label="Ask" disabled={!q.trim() || sending}>
          {sending ? <Spinner /> : <Icon name="send" size={15} />}
        </button>
      </form>
    </div>
  );
}
