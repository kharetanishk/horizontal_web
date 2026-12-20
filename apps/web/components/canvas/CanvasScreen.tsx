"use client";

import { ReactFlowProvider } from "@xyflow/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type User } from "../../lib/api";
import { useCanvas } from "../../lib/store";
import { AppHeader, EditableTitle, Icon, Spinner } from "../ui";
import { Board } from "./Board";
import { Composer } from "./Composer";
import { MergeDialog } from "./MergeDialog";
import { SelectionToolbar } from "./SelectionToolbar";

export function CanvasScreen({ id }: { id: string }) {
  const router = useRouter();
  const status = useCanvas((s) => s.status);
  const canvas = useCanvas((s) => s.canvas);
  const empty = useCanvas((s) => Object.keys(s.nodes).length === 0);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    void useCanvas.getState().load(id);
    api.me().then(setUser).catch(() => {});
    return () => useCanvas.getState().reset();
  }, [id]);

  useEffect(() => {
    if (status === "unauthorized") router.replace("/");
  }, [status, router]);

  useEffect(() => {
    document.title = canvas?.title ? `${canvas.title} · nodemind` : "nodemind";
  }, [canvas?.title]);

  return (
    <div className="canvas-screen">
      <AppHeader email={user?.email}>
        <Link href="/" className="icon-btn" aria-label="Back to canvases"><Icon name="back" /></Link>
        {canvas && <EditableTitle value={canvas.title} onSave={(t) => void useCanvas.getState().rename(t)} className="canvas-head-title" />}
        <span className="notice">AI answers may contain errors</span>
      </AppHeader>

      {status === "loading" || status === "idle" || status === "unauthorized" ? (
        <main className="center-screen"><Spinner label="Opening canvas…" /></main>
      ) : status === "notfound" || status === "error" ? (
        <main className="center-screen">
          <h1 className="state-title">{status === "notfound" ? "Canvas not found" : "Couldn’t open this canvas"}</h1>
          <p className="muted">{status === "notfound" ? "It may have been deleted." : "Check your connection and try again."}</p>
          <div className="row">
            {status === "error" && <button className="btn btn-primary" onClick={() => void useCanvas.getState().load(id)}>Retry</button>}
            <Link href="/" className="btn btn-secondary">Back to canvases</Link>
          </div>
        </main>
      ) : empty ? (
        <main className="hero">
          <div className="hero-inner">
            <h1 className="hero-title">What do you want to learn?</h1>
            <p className="hero-sub">Ask a question. Then highlight any part of the answer to ask a doubt beside it — your main thread stays put.</p>
            <Composer hero />
            <ul className="hero-tips" aria-label="How it works">
              <li><span className="tip-dot" style={{ background: "var(--primary)" }} />Main thread flows down</li>
              <li><span className="tip-dot" style={{ background: "var(--accent)" }} />Doubts branch to the right</li>
              <li><span className="tip-dot" style={{ background: "var(--success)" }} />Merge a branch back as one line</li>
            </ul>
          </div>
        </main>
      ) : (
        <main className="canvas-main-area">
          <ReactFlowProvider>
            <Board />
          </ReactFlowProvider>
          <div className="composer-dock"><Composer /></div>
          <SelectionToolbar />
          <MergeDialog />
        </main>
      )}
    </div>
  );
}
