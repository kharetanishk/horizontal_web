"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { CanvasScreen } from "../../components/canvas/CanvasScreen";
import { Spinner } from "../../components/ui";

function CanvasRoute() {
  const id = useSearchParams().get("id");
  if (!id)
    return (
      <main className="center-screen">
        <h1 className="state-title">No canvas selected</h1>
        <Link href="/" className="btn btn-secondary">Back to canvases</Link>
      </main>
    );
  return <CanvasScreen id={id} />;
}

export default function CanvasPage() {
  return (
    <Suspense fallback={<main className="center-screen"><Spinner label="Opening canvas…" /></main>}>
      <CanvasRoute />
    </Suspense>
  );
}
