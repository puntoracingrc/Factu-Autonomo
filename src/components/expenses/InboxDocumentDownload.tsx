"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useWorkspaceStorage } from "@/context/WorkspaceStorageContext";
import { downloadInboxDocument } from "@/lib/expense-originals/client";

export function InboxDocumentDownload({ id }: { id: string }) {
  const { ownerScope } = useWorkspaceStorage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    if (busy || !ownerScope) return;
    setBusy(true);
    setError("");
    try {
      await downloadInboxDocument(id, ownerScope);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo descargar el original.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" variant="secondary" disabled={busy || !ownerScope} onClick={download}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
        {busy ? "Descargando…" : "Descargar original"}
      </Button>
      {error && <p role="alert" className="mt-1 max-w-xs text-sm text-red-700">{error}</p>}
    </div>
  );
}
