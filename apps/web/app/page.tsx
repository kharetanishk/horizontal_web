"use client";

import { useEffect, useState } from "react";
import { CanvasList } from "../components/CanvasList";
import { SignIn } from "../components/SignIn";
import { Spinner } from "../components/ui";
import { api, ApiError, type User } from "../lib/api";

export default function Home() {
  const [me, setMe] = useState<User | null | "loading" | "error">("loading");
  const check = () => {
    setMe("loading");
    api.me().then(setMe).catch((e) => setMe(e instanceof ApiError && e.status === 401 ? null : "error"));
  };
  useEffect(() => {
    api.me().then(setMe).catch((e) => setMe(e instanceof ApiError && e.status === 401 ? null : "error"));
  }, []);

  if (me === "loading") return <main className="center-screen"><Spinner label="Loading…" /></main>;
  if (me === "error")
    return (
      <main className="center-screen">
        <p>Can&apos;t reach nodemind right now.</p>
        <button className="btn btn-secondary" onClick={check}>Retry</button>
      </main>
    );
  if (me === null) return <SignIn onSignedIn={setMe} />;
  return <CanvasList user={me} />;
}
