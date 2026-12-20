"use client";

import { useState } from "react";
import { api, ApiError, describeError, type User } from "../lib/api";
import { BrandMark, Spinner } from "./ui";

export function SignIn({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await api.login(email.trim(), password));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Email or password is incorrect." : describeError(err));
      setBusy(false);
    }
  };

  return (
    <main className="auth-page">
      <form className="auth-card" onSubmit={submit} noValidate={false}>
        <div className="auth-brand"><BrandMark size={34} /><span>nodemind</span></div>
        <h1 className="auth-title">Welcome back</h1>
        <p className="auth-lede">Ask any doubt beside the answer, without losing your place.</p>
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} />
        </label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy || !email || !password}>
          {busy ? <Spinner label="Signing in…" /> : "Continue"}
        </button>
        <p className="auth-foot">nodemind is invite-only. Use the link from your invite to set a password.</p>
      </form>
    </main>
  );
}
