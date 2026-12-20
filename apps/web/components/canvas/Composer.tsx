"use client";

import { useMemo, useRef, useState } from "react";
import { approxTokens, buildGraph, enclosingBranch, hiddenNodes, mainLeaf, pathTo, threadLeaf } from "../../lib/graph";
import { doubtChip } from "../../lib/doubts";
import { displayContent, useCanvas } from "../../lib/store";
import { Icon, Spinner } from "../ui";

const MAX = 8000;
const fmt = new Intl.NumberFormat();

export function Composer({ hero = false }: { hero?: boolean }) {
  const nodes = useCanvas((s) => s.nodes);
  const edges = useCanvas((s) => s.edges);
  const live = useCanvas((s) => s.live);
  const selectedId = useCanvas((s) => s.selectedId);
  const sending = useCanvas((s) => s.sending);
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  const t = useMemo(() => {
    const g = buildGraph(nodes, edges);
    const hidden = hiddenNodes(g);
    const start = selectedId && nodes[selectedId] && !hidden.has(selectedId) ? selectedId : mainLeaf(g);
    const leafId = start ? threadLeaf(g, start) : null;
    const leaf = leafId ? nodes[leafId] : null;
    const path = leafId ? pathTo(g, leafId) : [];
    const linked = path.length ? (g.links.get(path[0]) ?? []).map((e) => e.source_id) : [];
    const chars = [...linked, ...path].reduce((sum, id) => sum + (nodes[id] ? displayContent(nodes[id], live).length : 0), 0);
    const branch = leafId ? enclosingBranch(g, leafId) : null;
    const blocked = !leaf ? null
      : leaf.type === "user_message" || leaf.status === "streaming" ? "Waiting for the answer to finish…"
      : leaf.status === "error" ? "The last answer failed. Retry it above to continue this thread."
      : null;
    return { leafId, chars, branch, blocked, linked: linked.length > 0 };
  }, [nodes, edges, live, selectedId]);

  const content = text.trim();
  const tokens = approxTokens(t.chars + content.length);
  const canSend = !!content && content.length <= MAX && !t.blocked && !sending;

  const submit = async () => {
    if (!canSend) return;
    const ok = await useCanvas.getState().send({ parentId: t.leafId, edge: "reply", content });
    if (ok) setText("");
    ref.current?.focus();
  };

  return (
    <form
      className={hero ? "composer composer-hero" : "composer"}
      onSubmit={(e) => { e.preventDefault(); void submit(); }}
    >
      {!hero && (
        <div className="composer-meta">
          <span className={t.branch ? "target target-branch" : t.linked ? "target target-link" : "target"}
            style={t.branch ? ({ "--dt": `var(--dt-${t.branch.doubt_type ?? "free"})` } as React.CSSProperties) : undefined}>
            <span className="target-dot" aria-hidden="true" />
            {t.branch ? `Branch · ${doubtChip(t.branch.doubt_type)}` : t.linked ? "Linked thread" : "Main thread"}
          </span>
          <span className="spacer" />
          <span className="tokens" title="Approximate context for this path (characters ÷ 4)">≈ {fmt.format(tokens)} tokens</span>
        </div>
      )}
      <div className="composer-box">
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder={t.blocked ?? (hero ? "Ask anything — a concept, a proof, a piece of code…" : "Ask a follow-up…")}
          aria-label={hero ? "What do you want to learn?" : "Reply"}
          rows={hero ? 3 : 1}
          autoFocus={hero}
          disabled={!!t.blocked}
        />
        <button className="send" aria-label="Send" disabled={!canSend}>
          {sending ? <Spinner /> : <Icon name="send" size={18} />}
        </button>
      </div>
      <div className="composer-foot">
        <span>Enter to send · Shift+Enter for a new line</span>
        {content.length > MAX * 0.9 && <span className={content.length > MAX ? "over" : ""}>{fmt.format(content.length)} / {fmt.format(MAX)}</span>}
        {hero && <span className="tokens">≈ {fmt.format(tokens)} tokens</span>}
      </div>
    </form>
  );
}
