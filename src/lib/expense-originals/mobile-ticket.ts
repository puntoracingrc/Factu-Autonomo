import { consumeExpenseScan } from "@/lib/billing/scan-usage-server";
import { hasUnlimitedAiAccessForCompany } from "@/lib/billing/unlimited-ai-access";
import { extractExpenseFromImage } from "@/lib/expense-scan/openai";
import type { ExpenseInboxItemStatus } from "@/lib/expense-inbox";
import {
  archiveOriginal, ExpenseOriginalError, findOriginal, originalDigest,
  originalsAdmin, readOriginal,
} from "./storage";
import { originalFileName, originalMimeType } from "./types";

const extensions = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["image/gif", "gif"],
]);

export async function receiveMobileTicket(userId: string, bytes: Uint8Array, mime: string, name: string) {
  const extension = extensions.get(mime);
  if (!extension) throw new ExpenseOriginalError("INVALID_FILE", 415, "Elige una foto JPG, PNG, WebP o GIF.");
  const fileName = originalFileName(name);
  const record = await archiveOriginal({
    userId, kind: "inbox", bindingId: originalDigest(bytes), bytes, mimeType: mime,
    fileName: originalMimeType(fileName) === mime ? fileName : `ticket.${extension}`,
  });
  const admin = originalsAdmin();
  const hash = `sha256:${record.sha256}`;
  // The unique company + file hash also covers lost replies, concurrent uploads and email duplicates.
  const inserted = await admin.from("expense_inbox_items").insert({
    user_id: userId, source: "mobile_camera", alias_token: "", status: "pending",
    attachment_hash: hash, attachment_size: record.byte_size,
    attachment_filename: record.file_name, attachment_content_type: record.mime_type,
  }).select("id,status").single();
  if (inserted.error && inserted.error.code !== "23505") throw inserted.error;
  const row = inserted.error
    ? await admin.from("expense_inbox_items").select("id,status").eq("user_id", userId).eq("attachment_hash", hash).single()
    : inserted;
  if (row.error || !row.data?.id) {
    throw new ExpenseOriginalError("UNAVAILABLE", 503, "No se pudo confirmar la entrada en Gastos. Reintenta la misma foto.");
  }
  return {
    id: String(row.data.id), status: row.data.status as ExpenseInboxItemStatus,
    sha256: record.sha256, size: record.byte_size, duplicate: Boolean(inserted.error),
  };
}

/** Reading the amount is optional. The verified photo is already available for manual review. */
export async function analyzeMobileTicket(input: {
  userId: string; billingUserId: string; companyId: string; email?: string;
  id: string;
}, retry = false) {
  const admin = originalsAdmin();
  const claimedAt = new Date().toISOString();
  const staleBefore = new Date(Date.parse(claimedAt) - 120_000).toISOString();
  let claim = admin.from("expense_inbox_items").update({ status: "processing", scan_error: null, updated_at: claimedAt })
    .eq("user_id", input.userId).eq("id", input.id).eq("source", "mobile_camera")
    .is("scan_payload", null)
    .or(`status.eq.pending,and(status.eq.processing,updated_at.lt.${staleBefore})`);
  if (!retry) claim = claim.is("scan_error", null);
  const { data: claimed, error: claimError } = await claim.select("id").maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return;
  // Leave time in the background invocation to make a slow provider call retryable.
  const signal = AbortSignal.timeout(45_000);
  let payload = null;
  let message: string | null = "Puedes introducir los datos mirando la foto.";
  try {
    const unlimited = await hasUnlimitedAiAccessForCompany({ companyId: input.companyId, user: { email: input.email } });
    const gate = unlimited ? { allowed: true, reason: undefined } : await consumeExpenseScan(input.billingUserId);
    if (gate.allowed) {
      const { record, bytes } = await readMobileTicket(input.userId, input.id);
      const scan = await extractExpenseFromImage(Buffer.from(bytes).toString("base64"), record.mime_type, signal);
      if (scan.data) { payload = scan.data; message = null; }
      else if (scan.error) message = scan.error;
    } else if (gate.reason) message = gate.reason;
  } catch { /* The ticket stays reviewable if reading it fails. */ }
  const { error } = await admin.from("expense_inbox_items")
    .update({ status: "pending", scan_payload: payload, scan_error: message, updated_at: new Date().toISOString() })
    .eq("user_id", input.userId).eq("id", input.id).eq("source", "mobile_camera")
    .eq("status", "processing").eq("updated_at", claimedAt);
  if (error) throw error;
}

export async function readMobileTicket(userId: string, id: string) {
  const { data, error } = await originalsAdmin().from("expense_inbox_items")
    .select("attachment_hash,attachment_size,attachment_content_type")
    .eq("user_id", userId).eq("id", id).eq("source", "mobile_camera").in("status", ["pending", "processing", "processed"]).maybeSingle();
  if (error) throw error;
  if (!data) throw new ExpenseOriginalError("NOT_FOUND", 404, "Este ticket no está disponible en esta empresa.");
  const hash = String(data.attachment_hash).slice(7);
  const record = await findOriginal(userId, "inbox", hash);
  if (!record || data.attachment_hash !== `sha256:${record.sha256}` || record.byte_size !== data.attachment_size ||
    record.mime_type !== data.attachment_content_type || !extensions.has(record.mime_type)) {
    throw new ExpenseOriginalError("UNAVAILABLE", 502, "No se pudo verificar la foto del ticket.");
  }
  return { record, bytes: await readOriginal(record) };
}
