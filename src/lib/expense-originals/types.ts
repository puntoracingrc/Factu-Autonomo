/** Originals never enter AppData, its backups, outboxes, or browser storage. */
export const EXPENSE_ORIGINAL_MAX_BYTES = 4 * 1024 * 1024;
export const EXPENSE_ORIGINAL_STATUS_LIMIT = 200;
export const EXPENSE_ORIGINAL_REFRESH_EVENT = "factu:expense-originals:refresh";
export type ExpenseOriginalStatus = "archived" | "inbox";
export type ExpenseOriginalStatuses = Record<string, ExpenseOriginalStatus>;

const mimeByExtension: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  xml: "application/xml",
  xsig: "application/xml",
};
export const EXPENSE_ORIGINAL_ACCEPT = Object.keys(mimeByExtension)
  .map((extension) => `.${extension}`).join(",");

export function originalExtension(mime: string): string | undefined {
  return Object.keys(mimeByExtension).find((key) => mimeByExtension[key] === mime);
}

/** These formats are attachments for manual review, never image inputs. */
export function isReviewDocument(mime: string | null | undefined): boolean {
  return !!mime && mime !== "application/pdf" && !mime.startsWith("image/") && !!originalExtension(mime);
}

export function inboxOriginalName(name: string, mime: string): string {
  const safe = originalFileName(name);
  if (safe.includes(".") && originalMimeType(safe) === mime) return safe;
  return `${safe.slice(0, 170) || "factura-proveedor"}.${originalExtension(mime) ?? "bin"}`;
}
export function originalFileName(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\]/gu, "_")
    .trim()
    .slice(0, 180);
}
export function originalMimeType(name: string): string | null {
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  return Object.hasOwn(mimeByExtension, extension)
    ? mimeByExtension[extension]
    : null;
}
export function originalFileError(file: {
  name: string;
  size: number;
}): string | null {
  if (!originalMimeType(file.name))
    return "Usa PDF, PNG/JPG/WebP/GIF, Word, Excel, ODT, ODS o una factura XML/XSIG.";
  if (file.size <= 0) return "El archivo está vacío.";
  if (file.size > EXPENSE_ORIGINAL_MAX_BYTES)
    return "El original no puede superar 4 MB. Elige una copia de menor tamaño.";
  return null;
}
// Inspect only the bounded prologue and root name. No XML parser, entities,
// signature verification, stylesheet execution or external resources.
function invoiceXmlHeader(bytes: Uint8Array): boolean {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
    : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  let head = new TextDecoder(encoding).decode(bytes.subarray(0, 8192)).trimStart();
  head = head.replace(/^<\?xml\s[^?]*\?>\s*/u, "");
  while (head.startsWith("<!--")) {
    const end = head.indexOf("-->");
    if (end < 0) return false;
    head = head.slice(end + 3).trimStart();
  }
  return /^<(?:[A-Za-z_][\w.-]*:)?(?:Facturae|Invoice|CreditNote|CrossIndustryInvoice)(?=[\s/>])/u.test(head);
}

/** Documents are stored/downloaded only, never interpreted or rendered by Factu. */
export function originalSignatureMatches(
  bytes: Uint8Array,
  mime: string,
): boolean {
  const starts = (...signature: number[]) =>
    signature.every((value, index) => bytes[index] === value);
  if (mime === "application/pdf")
    return new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-");
  if (mime === "image/png") return starts(137, 80, 78, 71, 13, 10, 26, 10);
  if (mime === "image/jpeg") return starts(255, 216, 255);
  if (mime === "image/gif")
    return /^GIF8[79]a/u.test(new TextDecoder().decode(bytes.subarray(0, 6)));
  if (mime === "image/webp")
    return (
      new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
      new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP"
    );
  if (mime === "application/msword" || mime === "application/vnd.ms-excel")
    return starts(208, 207, 17, 224, 161, 177, 26, 225);
  if (mime.startsWith("application/vnd.openxmlformats-officedocument."))
    return starts(80, 75, 3, 4);
  if (mime === "application/xml") return invoiceXmlHeader(bytes);
  if (mime === mimeByExtension.odt || mime === mimeByExtension.ods) {
    // ODF stores its media type uncompressed in the first ZIP entry.
    return starts(80, 75, 3, 4) &&
      new TextDecoder().decode(bytes.subarray(30, 38 + mime.length)) === "mimetype" + mime;
  }
  return false;
}
