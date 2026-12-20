"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { BrandMark, Spinner } from "../../components/ui";
import { api, ApiError, describeError } from "../../lib/api";

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};
const readToken = () => new URLSearchParams(window.location.hash.slice(1)).get("t") ?? "";

export default function InvitePage() {
  const router = useRouter();
  const token = useSyncExternalStore(subscribe, readToken, () => null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tooShort = password.length > 0 && password.length < 12;
  const mismatch = confirm.length > 0 && confirm !== password;
  const valid = password.length >= 12 && password.length <= 128 && confirm === password;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !token) return;
    setBusy(true);
    setError(null);
    try {
      await api.acceptInvite(token, password);
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError && (err.status === 404 || err.status === 401 || err.status === 410)
        ? "This invite link is invalid or has expired. Ask for a new one."
        : describeError(err));
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand"><BrandMark size={34} /><span>nodemind</span></div>
        <h1 className="auth-title">You&apos;re invited</h1>
        {token === "" ? (
          <p className="field-error" role="alert">This invite link is missing its token. Open the full link from your invite.</p>
        ) : (
          <>
            <p className="auth-lede">Choose a password to finish setting up your account.</p>
            <label className="field">
              <span>Password</span>
              <input type="password" autoComplete="new-password" minLength={12} maxLength={128} required autoFocus
                value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={tooShort} aria-describedby="pw-hint" />
              <small id="pw-hint" className={tooShort ? "hint hint-bad" : "hint"}>12–128 characters.</small>
            </label>
            <label className="field">
              <span>Confirm password</span>
              <input type="password" autoComplete="new-password" required value={confirm}
                onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
              {mismatch && <small className="hint hint-bad">Passwords don&apos;t match.</small>}
            </label>
            {error && <p className="field-error" role="alert">{error}</p>}
            <button className="btn btn-primary btn-block" disabled={!valid || busy || !token}>
              {busy ? <Spinner label="Creating account…" /> : "Create account"}
            </button>
          </>
        )}
      </form>
    </main>
  );
}
