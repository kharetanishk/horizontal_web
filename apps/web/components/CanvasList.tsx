"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, describeError, type CanvasSummary, type User } from "../lib/api";
import { toast } from "../lib/toast";
import { AppHeader, ConfirmDialog, EditableTitle, Icon, Spinner } from "./ui";

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
function ago(iso: string) {
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [[60, "second"], [60, "minute"], [24, "hour"], [7, "day"], [4.35, "week"], [12, "month"]];
  let v = s;
  for (const [n, unit] of steps) {
    if (Math.abs(v) < n) return rtf.format(Math.round(v), unit);
    v /= n;
  }
  return rtf.format(Math.round(v), "year");
}

export function CanvasList({ user }: { user: User }) {
  const router = useRouter();
  const [items, setItems] = useState<CanvasSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [toDelete, setToDelete] = useState<CanvasSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = () => {
    setFailed(false);
    api.listCanvases().then(setItems).catch(() => setFailed(true));
  };
  useEffect(() => {
    api.listCanvases().then(setItems).catch(() => setFailed(true));
  }, []);

  const create = async () => {
    setCreating(true);
    try {
      const c = await api.createCanvas();
      router.push(`/canvas?id=${c.id}`);
    } catch (e) {
      toast(describeError(e));
      setCreating(false);
    }
  };

  const rename = async (c: CanvasSummary, title: string) => {
    setItems((xs) => xs?.map((x) => (x.id === c.id ? { ...x, title } : x)) ?? null);
    try {
      await api.renameCanvas(c.id, title);
    } catch (e) {
      setItems((xs) => xs?.map((x) => (x.id === c.id ? c : x)) ?? null);
      toast(describeError(e));
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await api.deleteCanvas(toDelete.id);
      setItems((xs) => xs?.filter((x) => x.id !== toDelete.id) ?? null);
      toast("Canvas deleted", "success");
      setToDelete(null);
    } catch (e) {
      toast(describeError(e));
    }
    setDeleting(false);
  };

  return (
    <>
      <AppHeader email={user.email} />
      <main className="page">
        <div className="page-head">
          <div>
            <h1 className="page-title">Your canvases</h1>
            <p className="page-sub">Each canvas is one learning session: a main thread with doubts branching beside it.</p>
          </div>
          <button className="btn btn-primary" onClick={create} disabled={creating}>
            {creating ? <Spinner /> : <Icon name="plus" />} New canvas
          </button>
        </div>

        {failed ? (
          <div className="banner banner-error" role="alert">
            Couldn&apos;t load canvases.
            <button className="btn btn-secondary btn-sm" onClick={load}><Icon name="retry" size={14} /> Retry</button>
          </div>
        ) : items === null ? (
          <ul className="canvas-list" aria-busy="true" aria-label="Loading canvases">
            {[0, 1, 2].map((i) => <li key={i} className="canvas-row skeleton-row"><span className="skeleton w-60" /><span className="skeleton w-20" /></li>)}
          </ul>
        ) : items.length === 0 ? (
          <div className="empty">
            <div className="empty-art" aria-hidden="true">
              <span className="dot d1" /><span className="dot d2" /><span className="dot d3" /><span className="line l1" /><span className="line l2" />
            </div>
            <h2>No canvases yet</h2>
            <p>Start with a question. Highlight anything in the answer to branch a doubt beside it.</p>
            <button className="btn btn-primary" onClick={create} disabled={creating}><Icon name="plus" /> New canvas</button>
          </div>
        ) : (
          <ul className="canvas-list">
            {items.map((c) => (
              <li key={c.id} className="canvas-row">
                <Link href={`/canvas?id=${c.id}`} className="canvas-link" aria-label={`Open ${c.title || "Untitled"}`}>
                  <span className="canvas-icon" aria-hidden="true"><Icon name="branch" size={16} /></span>
                </Link>
                <div className="canvas-main">
                  <EditableTitle value={c.title} onSave={(t) => rename(c, t)} className="canvas-title" />
                  <span className="canvas-meta">Updated {ago(c.updated_at)}</span>
                </div>
                <Link href={`/canvas?id=${c.id}`} className="btn btn-secondary btn-sm">Open</Link>
                <button className="icon-btn danger" aria-label={`Delete ${c.title || "Untitled"}`} onClick={() => setToDelete(c)}>
                  <Icon name="trash" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>
      <ConfirmDialog
        open={!!toDelete}
        title="Delete canvas?"
        body={<p>&ldquo;{toDelete?.title || "Untitled"}&rdquo; and every message in it will be permanently deleted. This can&apos;t be undone.</p>}
        confirm="Delete"
        busy={deleting}
        onConfirm={remove}
        onCancel={() => setToDelete(null)}
      />
    </>
  );
}
