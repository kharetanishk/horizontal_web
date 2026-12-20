"use client";

import { useEffect, useState } from "react";
import { api, describeError } from "../../lib/api";
import { useCanvas } from "../../lib/store";
import { toast } from "../../lib/toast";
import { Icon, Modal, Spinner } from "../ui";

export function MergeDialog() {
  const edgeId = useCanvas((s) => s.mergeEdgeId);
  const close = () => useCanvas.getState().setMerge(null);
  return (
    <Modal open={!!edgeId} onClose={close} labelledBy="merge-title">
      {edgeId && <MergeForm key={edgeId} edgeId={edgeId} onDone={close} />}
    </Modal>
  );
}

function MergeForm({ edgeId, onDone }: { edgeId: string; onDone: () => void }) {
  const [phase, setPhase] = useState<"writing" | "edit" | "failed" | "saving">("writing");
  const [text, setText] = useState("");

  const propose = () => {
    api.mergeProposal(edgeId)
      .then((r) => { setText(r.summary.slice(0, 200)); setPhase("edit"); })
      .catch(() => setPhase("failed"));
  };
  useEffect(propose, [edgeId]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const summary = text.trim();
    if (!summary) return;
    setPhase("saving");
    try {
      const edge = await api.merge(edgeId, summary);
      const { putEdge, select } = useCanvas.getState();
      putEdge(edge);
      select(edge.source_id, true);
      toast("Branch merged back", "success");
      onDone();
    } catch (err) {
      toast(describeError(err));
      setPhase("edit");
    }
  };

  return (
    <form onSubmit={save}>
      <h2 id="merge-title" className="modal-title"><Icon name="merge" /> Merge branch back</h2>
      <p className="modal-body">The branch collapses into a one-line summary on its parent. You can expand it again any time.</p>
      <label className="field">
        <span>What did you take away?</span>
        {phase === "writing" ? (
          <div className="skeleton-field" aria-busy="true"><Spinner label="Writing summary…" /></div>
        ) : (
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} autoFocus
            placeholder="e.g. Closures keep a reference to the scope, not a copy" disabled={phase === "saving"} />
        )}
        <small className="hint hint-row">
          {phase === "failed" ? (
            <span className="hint-bad">Couldn&apos;t write a summary. Write your own, or <button type="button" className="link" onClick={() => { setPhase("writing"); propose(); }}>try again</button>.</span>
          ) : <span>Edit the AI&apos;s suggestion so it&apos;s in your words.</span>}
          <span className="count">{text.length}/200</span>
        </small>
      </label>
      <div className="modal-actions">
        <button type="button" className="btn btn-secondary" onClick={onDone}>Cancel</button>
        <button className="btn btn-primary" disabled={!text.trim() || phase === "writing" || phase === "saving"}>
          {phase === "saving" ? <Spinner /> : <Icon name="check" />} Merge
        </button>
      </div>
    </form>
  );
}
