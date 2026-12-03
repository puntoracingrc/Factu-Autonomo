"use client";

import { useEffect, useState } from "react";
import { useWorkspaceStorage } from "@/context/WorkspaceStorageContext";
import { downloadTicketPhoto } from "@/lib/expense-originals/client";

export function InboxTicketPhoto({ id }: { id: string }) {
  const { ownerScope } = useWorkspaceStorage();
  const [attempt, setAttempt] = useState(0);
  const [photo, setPhoto] = useState<{ key: string; url?: string; error?: string }>();
  const key = `${ownerScope}/${id}/${attempt}`;
  useEffect(() => {
    if (!ownerScope) return;
    const controller = new AbortController();
    let url: string | undefined;
    void downloadTicketPhoto(id, ownerScope, controller.signal).then(({ bytes, mimeType }) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
      setPhoto({ key, url });
    }).catch(() => {
      if (!controller.signal.aborted) setPhoto({ key, error: "No se pudo abrir la foto del ticket." });
    });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [id, ownerScope, key]);
  const current = photo?.key === key ? photo : undefined;
  return <section className="rounded-2xl border border-slate-200 bg-white p-4" aria-label="Foto del ticket">
    <h2 className="mb-2 font-bold text-slate-900">Foto del ticket</h2>
    {current?.url ? <a href={current.url} target="_blank" rel="noopener noreferrer" aria-label="Abrir la foto a tamaño completo">
      {/* A verified, temporary blob can only be viewed in this browser. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={current.url} alt="Ticket fotografiado" className="max-h-80 max-w-full object-contain" />
      <span className="text-sm font-bold text-blue-700">Ampliar foto</span>
    </a> : current?.error ? <p role="alert">{current.error} <button type="button" className="font-bold text-blue-700" onClick={() => setAttempt(n => n + 1)}>Reintentar</button></p> : <p role="status">Abriendo la foto…</p>}
  </section>;
}
