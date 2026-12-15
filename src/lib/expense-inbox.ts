import { normalizeExpenseScanPayload, type ExpenseScanPayload } from "./expense-scan/schema";
import { isReviewDocument, originalExtension, originalMimeType } from "./expense-originals/types";

export const DEFAULT_EXPENSE_INBOX_DOMAIN = "mail.facturacion-autonomos.app";
export const EXPENSE_INBOX_LOCAL_PART = "gastos";
const EXPENSE_INBOX_ALIAS_FALLBACK = "mi-negocio";
const EXPENSE_INBOX_ALIAS_MAX_LENGTH = 48;
const EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MAX_LENGTH = 3;
const EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MIN_LENGTH = 2;
const EXPENSE_INBOX_PRIVATE_SUFFIX_LENGTH = 8;

export type ExpenseInboxDeliveryState = "ready" | "needs_setup" | "unknown";

export interface ExpenseInboxDeliveryStatus {
  state: ExpenseInboxDeliveryState;
  message: string;
  mxHosts?: string[];
}

export type ExpenseInboxItemStatus =
  | "pending"
  | "processing"
  | "processed"
  | "ignored"
  | "duplicate"
  | "error";

export interface ExpenseInboxAttachmentInput {
  filename?: string | null;
  contentType?: string | null;
  content?: string | null;
  contentBase64?: string | null;
  base64?: string | null;
  data?: string | null;
  url?: string | null;
  size?: number | null;
  /** Opaque Resend identifiers. They are stored server-side and never exposed. */
  providerEmailId?: string | null;
  providerAttachmentId?: string | null;
}

export interface ExpenseInboxInboundEmail {
  to: string[];
  fromEmail: string;
  fromName?: string;
  subject?: string;
  text?: string;
  html?: string;
  attachments: ExpenseInboxAttachmentInput[];
}

export interface ResendReceivedAttachmentMetadata
  extends Pick<ExpenseInboxAttachmentInput, "filename" | "contentType" | "size"> {
  id: string;
  contentDisposition?: string;
  contentId?: string;
}

export interface ResendReceivedEmailMetadata {
  emailId: string;
  email: ExpenseInboxInboundEmail;
  attachments: ResendReceivedAttachmentMetadata[];
}

export interface ExpenseInboxItem {
  id: string;
  source?: "mobile_camera" | "email_forward";
  updatedAt?: string;
  fromEmail?: string;
  fromName?: string;
  subject?: string;
  receivedAt: string;
  attachmentFilename: string;
  attachmentContentType: string;
  attachmentSize: number;
  attachmentHash: string;
  status: ExpenseInboxItemStatus;
  scanPayload?: ExpenseScanPayload;
  scanError?: string;
  canRetry?: boolean;
  createdAt: string;
}

export function isExpenseInboxQuotaError(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.toLowerCase();
  return (
    normalized.includes("escaneos incluidos") ||
    normalized.includes("unidades ia incluidas") ||
    normalized.includes("no quedan escaneos ia")
  );
}

export function mobileTicketNeedsAnalysis(item: ExpenseInboxItem, now = Date.now()): boolean {
  if (item.source !== "mobile_camera" || item.scanPayload || item.scanError) return false;
  return item.status === "pending" || (item.status === "processing" &&
    Date.parse(item.updatedAt ?? item.createdAt) < now - 120_000);
}

export function shouldRetryExpenseInboxItem(input: {
  status: ExpenseInboxItemStatus;
  scanError?: string;
  explicitRetry: boolean;
}): boolean {
  return (
    input.status === "error" &&
    (input.explicitRetry || isExpenseInboxQuotaError(input.scanError))
  );
}

function cleanMxHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/g, "");
}

function isResendReceivingDomain(domain: string): boolean {
  return cleanMxHost(domain).endsWith(".resend.app");
}

function isResendInboundMxHost(host: string): boolean {
  const cleanHost = cleanMxHost(host);
  return cleanHost.includes("resend") || cleanHost.includes("inbound-smtp.");
}

export function classifyExpenseInboxDelivery(
  domain: string,
  mxHosts: string[],
): ExpenseInboxDeliveryStatus {
  const cleanDomain = cleanMxHost(domain);
  const hosts = Array.from(new Set(mxHosts.map(cleanMxHost).filter(Boolean)));

  if (isResendReceivingDomain(cleanDomain)) {
    return {
      state: "ready",
      message: "El buzón de gastos usa el dominio de recepción de Resend.",
      mxHosts: hosts,
    };
  }

  if (hosts.some(isResendInboundMxHost)) {
    return {
      state: "ready",
      message: "El dominio del buzón parece conectado para recibir emails.",
      mxHosts: hosts,
    };
  }

  if (hosts.some((host) => host.includes("ionos"))) {
    return {
      state: "needs_setup",
      message:
        "Este buzón todavía no está listo para recibir: el correo entra en IONOS y allí no existe este buzón dinámico. Configura un buzón comodín/alias en IONOS o apunta el MX del subdominio a Resend Inbound.",
      mxHosts: hosts,
    };
  }

  if (hosts.length === 0) {
    return {
      state: "needs_setup",
      message: `El dominio ${cleanDomain} no tiene MX de recepción configurado.`,
      mxHosts: hosts,
    };
  }

  return {
    state: "unknown",
    message:
      "No puedo confirmar que el dominio del buzón esté conectado a Resend Inbound. Si los emails rebotan, revisa el MX o el reenvío desde tu proveedor de correo.",
    mxHosts: hosts,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function cleanEmailValue(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = value.match(/<([^>]+)>/);
  return (match?.[1] ?? value).trim();
}

function normalizeEmailList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((item) =>
        typeof item === "string"
          ? item.split(",")
          : item && typeof item === "object"
            ? [
                cleanEmailValue(
                  (item as Record<string, unknown>).email ??
                    (item as Record<string, unknown>).Email ??
                    (item as Record<string, unknown>).address,
                ),
              ]
            : [],
      )
      .map(cleanEmailValue)
      .filter(Boolean);
  }

  if (typeof value === "string") {
    return value.split(",").map(cleanEmailValue).filter(Boolean);
  }

  if (value && typeof value === "object") {
    return normalizeEmailList([
      (value as Record<string, unknown>).email ??
        (value as Record<string, unknown>).Email ??
        (value as Record<string, unknown>).address,
    ]);
  }

  return [];
}

function normalizeAttachment(raw: unknown): ExpenseInboxAttachmentInput | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const filename =
    source.filename ??
    source.name ??
    source.Name ??
    source.FileName ??
    source.fileName;
  const contentType =
    source.contentType ??
    source.content_type ??
    source.ContentType ??
    source.mimeType ??
    source.MimeType ??
    source.type;
  const content =
    source.content ??
    source.Content ??
    source.contentBase64 ??
    source.base64 ??
    source.data;
  const size = source.size ?? source.Size;

  return {
    filename: typeof filename === "string" ? filename : undefined,
    contentType: typeof contentType === "string" ? contentType : undefined,
    content: typeof content === "string" ? content : undefined,
    contentBase64:
      typeof source.contentBase64 === "string" ? source.contentBase64 : undefined,
    base64: typeof source.base64 === "string" ? source.base64 : undefined,
    data: typeof source.data === "string" ? source.data : undefined,
    url: typeof source.url === "string" ? source.url : undefined,
    size: typeof size === "number" ? size : undefined,
  };
}

function uniqueEmails(values: string[]): string[] {
  return Array.from(new Set(values.map((email) => email.toLowerCase())));
}

function fromEmailObject(value: unknown): { email: string; name?: string } {
  if (typeof value === "string") {
    return { email: cleanEmailValue(value) };
  }

  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const email = cleanEmailValue(source.email ?? source.Email ?? source.address);
    const name = source.name ?? source.Name;
    return {
      email,
      name: typeof name === "string" ? name.trim() || undefined : undefined,
    };
  }

  return { email: "" };
}

export function buildExpenseInboxAddress(
  aliasToken: string,
  domain = DEFAULT_EXPENSE_INBOX_DOMAIN,
): string {
  return `${aliasToken}@${domain}`;
}

export function extractExpenseInboxAliasToken(
  recipient: string,
  expectedDomain?: string,
): string | null {
  const email = cleanEmailValue(recipient).toLowerCase();
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [localPart, domain] = parts;
  if (expectedDomain && domain !== expectedDomain.trim().toLowerCase()) return null;
  // Replaced addresses must not remain alternate ways into an active inbox.
  if (
    localPart.startsWith(`${EXPENSE_INBOX_LOCAL_PART}-`) ||
    localPart.startsWith(`${EXPENSE_INBOX_LOCAL_PART}+`)
  ) return null;
  return /^[a-z0-9_-]{8,64}$/.test(localPart) ? localPart : null;
}

function normalizeExpenseInboxAliasSlug(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function normalizeExpenseInboxAliasBase(value: string | undefined): string {
  const normalized = normalizeExpenseInboxAliasSlug(value);
  const readable = normalized || EXPENSE_INBOX_ALIAS_FALLBACK;
  const longEnough = readable.length >= 8 ? readable : `${readable}-gastos`;
  return (
    longEnough
      .slice(0, EXPENSE_INBOX_ALIAS_MAX_LENGTH)
      .replace(/-+$/g, "") || EXPENSE_INBOX_ALIAS_FALLBACK
  );
}

export function compactExpenseInboxAliasBase(value: string | undefined): string {
  const normalized =
    normalizeExpenseInboxAliasSlug(value) ||
    normalizeExpenseInboxAliasSlug(EXPENSE_INBOX_ALIAS_FALLBACK);
  const words = normalized.split("-").filter(Boolean);
  const initials = words
    .map((word) => word[0])
    .join("")
    .slice(0, EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MAX_LENGTH);
  const readable = words
    .join("")
    .slice(0, EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MAX_LENGTH);
  const candidate =
    initials.length >= EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MIN_LENGTH
      ? initials
      : readable;
  if (candidate.length >= EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MIN_LENGTH) {
    return candidate;
  }
  const padded = `${candidate}${normalizeExpenseInboxAliasSlug(
    EXPENSE_INBOX_ALIAS_FALLBACK,
  ).replace(/-/g, "")}`;
  return padded.slice(0, EXPENSE_INBOX_PRIVATE_ALIAS_BASE_MAX_LENGTH);
}

export function buildFriendlyExpenseInboxAliasToken(
  base: string,
  counter = 1,
): string {
  const suffix = counter > 1 ? `-${counter}` : "";
  const cleanBase = normalizeExpenseInboxAliasBase(base);
  const baseMaxLength = Math.max(
    EXPENSE_INBOX_ALIAS_MAX_LENGTH - suffix.length,
    8,
  );
  const trimmedBase =
    cleanBase.slice(0, baseMaxLength).replace(/-+$/g, "") ||
    EXPENSE_INBOX_ALIAS_FALLBACK;
  return `${trimmedBase}${suffix}`;
}

export function normalizeExpenseInboxPrivateSuffix(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, EXPENSE_INBOX_PRIVATE_SUFFIX_LENGTH);
}

export function buildPrivateExpenseInboxAliasToken(
  base: string,
  suffix: string,
): string {
  const cleanSuffix = normalizeExpenseInboxPrivateSuffix(suffix);
  if (cleanSuffix.length < EXPENSE_INBOX_PRIVATE_SUFFIX_LENGTH) {
    throw new Error("El sufijo privado del buzón no es válido.");
  }

  const trimmedBase = compactExpenseInboxAliasBase(base);
  return `${trimmedBase}-${cleanSuffix}`;
}

export function nextFriendlyExpenseInboxAliasCounter(
  base: string,
  currentToken: string | undefined,
): number {
  if (!currentToken) return 1;

  if (currentToken === buildFriendlyExpenseInboxAliasToken(base, 1)) {
    return 2;
  }

  const match = currentToken.match(/-(\d+)$/);
  const currentCounter = Number(match?.[1]);
  if (
    Number.isInteger(currentCounter) &&
    currentCounter > 1 &&
    currentToken === buildFriendlyExpenseInboxAliasToken(base, currentCounter)
  ) {
    return currentCounter + 1;
  }

  return 1;
}

export function resolveExpenseInboxAttachmentMimeType(
  attachment: Pick<ExpenseInboxAttachmentInput, "filename" | "contentType">,
): string | null {
  const declared = attachment.contentType?.split(";")[0]?.trim().toLowerCase() || "";
  const contentType = declared === "text/xml" ? "application/xml" : declared;
  const filename = attachment.filename?.trim().toLowerCase() ?? "";
  const named = filename.includes(".") ? originalMimeType(filename) : null;
  if (named && isReviewDocument(named)) {
    // Some email clients use a generic container type or the older Office
    // MIME for both generations. The actual container is checked on receipt.
    if (!contentType || contentType === named || contentType === "application/octet-stream") return named;
    if (contentType === "application/zip" && /\.(?:docx|xlsx|odt|ods)$/u.test(filename)) return named;
    if (contentType === "application/msword" && filename.endsWith(".docx")) return named;
    if (contentType === "application/vnd.ms-excel" && filename.endsWith(".xlsx")) return named;
    return null;
  }
  if (isReviewDocument(contentType)) return filename.includes(".") ? null : contentType;
  return originalExtension(contentType) ? contentType : named;
}

export function isManualInboxDocument(item: ExpenseInboxItem): boolean {
  return item.source === "email_forward" && item.status === "pending" &&
    !item.scanPayload && isReviewDocument(item.attachmentContentType);
}

export function isSupportedExpenseInboxAttachment(
  attachment: Pick<ExpenseInboxAttachmentInput, "filename" | "contentType">,
): boolean {
  return Boolean(resolveExpenseInboxAttachmentMimeType(attachment));
}

export function normalizeExpenseInboxInboundPayload(
  raw: unknown,
): ExpenseInboxInboundEmail | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;

  const to = normalizeEmailList(
    source.to ??
      source.To ??
      source.recipients ??
      source.Recipients ??
      source.envelope_to,
  );
  const from = fromEmailObject(source.from ?? source.From ?? source.sender);
  const attachments = (
    Array.isArray(source.attachments)
      ? source.attachments
      : Array.isArray(source.Attachments)
        ? source.Attachments
        : []
  )
    .map(normalizeAttachment)
    .filter((item): item is ExpenseInboxAttachmentInput => Boolean(item));

  if (to.length === 0 || !from.email) return null;

  return {
    to,
    fromEmail: from.email,
    fromName: from.name,
    subject:
      typeof source.subject === "string"
        ? source.subject
        : typeof source.Subject === "string"
          ? source.Subject
          : undefined,
    text:
      typeof source.text === "string"
        ? source.text
        : typeof source.TextBody === "string"
          ? source.TextBody
          : undefined,
    html:
      typeof source.html === "string"
        ? source.html
        : typeof source.HtmlBody === "string"
          ? source.HtmlBody
          : undefined,
    attachments,
  };
}

export function normalizeResendReceivedEmailMetadata(
  raw: unknown,
): ResendReceivedEmailMetadata | null {
  if (!isRecord(raw) || raw.type !== "email.received" || !isRecord(raw.data)) {
    return null;
  }

  const data = raw.data;
  const emailId = typeof data.email_id === "string" ? data.email_id : "";
  const from = fromEmailObject(data.from);
  const to = uniqueEmails([
    ...normalizeEmailList(data.to),
    ...normalizeEmailList(data.received_for),
  ]);
  if (!emailId || !from.email || to.length === 0) return null;

  const attachments = (Array.isArray(data.attachments) ? data.attachments : [])
    .map((attachment): ResendReceivedAttachmentMetadata | null => {
      if (!isRecord(attachment)) return null;
      const id = typeof attachment.id === "string" ? attachment.id : "";
      if (!id) return null;
      return {
        id,
        filename:
          typeof attachment.filename === "string"
            ? attachment.filename
            : undefined,
        contentType:
          typeof attachment.content_type === "string"
            ? attachment.content_type
            : undefined,
        size: typeof attachment.size === "number" ? attachment.size : undefined,
        contentDisposition:
          typeof attachment.content_disposition === "string"
            ? attachment.content_disposition
            : undefined,
        contentId:
          typeof attachment.content_id === "string"
            ? attachment.content_id
            : undefined,
      };
    })
    .filter(
      (attachment): attachment is ResendReceivedAttachmentMetadata =>
        Boolean(attachment),
    );

  return {
    emailId,
    email: {
      to,
      fromEmail: from.email,
      fromName: from.name,
      subject: typeof data.subject === "string" ? data.subject : undefined,
      attachments: [],
    },
    attachments,
  };
}

export function mapExpenseInboxScanPayload(raw: unknown): ExpenseScanPayload | undefined {
  if (!raw) return undefined;
  return normalizeExpenseScanPayload(raw) ?? undefined;
}
