"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { dismissToast, useToasts } from "../lib/toast";

const PATHS = {
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3",
  edit: "M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4",
  back: "M15 18l-6-6 6-6",
  logout: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3",
  send: "M12 19V5M5 12l7-7 7 7",
  retry: "M4 4v6h6M20 20v-6h-6M5.5 15a7 7 0 0 0 12.4 2M18.5 9A7 7 0 0 0 6.1 7",
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "M5 12l5 5L20 7",
  collapse: "M8 4l4 4 4-4M8 20l4-4 4 4",
  expand: "M8 8l4-4 4 4M8 16l4 4 4-4",
  merge: "M6 4v6a6 6 0 0 0 6 6h6M14 12l4 4-4 4",
  branch: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
  home: "M3 11l9-7 9 7M5 10v10h14V10",
  x: "M6 6l12 12M18 6L6 18",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  move: "M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20",
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18",
} as const;

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 6v12M7 12h6l4-5" fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="7" cy="5" r="2.6" fill="var(--primary)" />
      <circle cx="7" cy="19" r="2.6" fill="var(--primary)" />
      <circle cx="18" cy="6" r="2.6" fill="var(--accent)" />
    </svg>
  );
}

export const Spinner = ({ label }: { label?: string }) => (
  <span className="spinner-wrap" role="status">
    <span className="spinner" aria-hidden="true" />
    {label && <span>{label}</span>}
  </span>
);

export function AppHeader({ email, children }: { email?: string; children?: ReactNode }) {
  const [out, setOut] = useState(false);
  const logout = async () => {
    setOut(true);
    await api.logout().catch(() => {});
    window.location.replace("/"); // full reload clears all client state
  };
  return (
    <header className="topbar">
      <Link href="/" className="brand" aria-label="nodemind home">
        <BrandMark />
        <span>nodemind</span>
      </Link>
      <div className="topbar-mid">{children}</div>
      <div className="topbar-right">
        {email && <span className="topbar-email" title={email}>{email}</span>}
        <button className="btn btn-ghost btn-sm" onClick={logout} disabled={out}>
          <Icon name="logout" size={15} /> Sign out
        </button>
      </div>
    </header>
  );
}

export function EditableTitle({ value, onSave, className = "" }: { value: string; onSave: (v: string) => void; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = (save: boolean) => {
    if (save && draft !== null && draft.trim() && draft.trim() !== value) onSave(draft.trim());
    setDraft(null);
  };
  if (draft === null)
    return (
      <button className={`title-btn ${className}`} onClick={() => setDraft(value)} title="Rename">
        <span className="truncate">{value || "Untitled"}</span>
        <Icon name="edit" size={13} />
      </button>
    );
  return (
    <input
      className={`title-input ${className}`}
      autoFocus
      aria-label="Title"
      value={draft}
      maxLength={200}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") done(false);
      }}
    />
  );
}

/** Native <dialog> modal: focus trap, Esc and backdrop for free. */
export function Modal({ open, onClose, labelledBy, children }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" aria-labelledby={labelledBy} onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}>
      {open && children}
    </dialog>
  );
}

export function ConfirmDialog(props: {
  open: boolean; title: string; body: ReactNode; confirm: string; busy?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal open={props.open} onClose={props.onCancel} labelledBy="confirm-title">
      <h2 id="confirm-title" className="modal-title">{props.title}</h2>
      <div className="modal-body">{props.body}</div>
      <div className="modal-actions">
        <button className="btn btn-secondary" onClick={props.onCancel}>Cancel</button>
        <button className="btn btn-danger" onClick={props.onConfirm} disabled={props.busy}>
          {props.busy ? <Spinner /> : null} {props.confirm}
        </button>
      </div>
    </Modal>
  );
}

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  return (
    <div className="toaster" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
          <span>{t.text}</span>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
