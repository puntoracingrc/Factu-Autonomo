import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeMobileTicket } from "./mobile-ticket";
import type { ExpenseScanPayload } from "@/lib/expense-scan/schema";

const mocks = vi.hoisted(() => ({
  db: vi.fn(), metadata: vi.fn(), original: vi.fn(), scan: vi.fn(), unlimited: vi.fn(), consume: vi.fn(),
}));
vi.mock("./storage", async importOriginal => ({
  ...await importOriginal<typeof import("./storage")>(),
  originalsAdmin: () => ({ from: mocks.db }), findOriginal: mocks.metadata, readOriginal: mocks.original,
}));
vi.mock("@/lib/billing/unlimited-ai-access", () => ({ hasUnlimitedAiAccessForCompany: mocks.unlimited }));
vi.mock("@/lib/billing/scan-usage-server", () => ({ consumeExpenseScan: mocks.consume }));
vi.mock("@/lib/expense-scan/openai", () => ({ extractExpenseFromImage: mocks.scan }));

const context = { id: "ticket", userId: "workspace", companyId: "company", billingUserId: "billing-owner" };
const bytes = Buffer.from("foto de prueba");
const metadata = { byte_size: bytes.length, mime_type: "image/png", sha256: "a".repeat(64) };
const scan: ExpenseScanPayload = {
  document: { kind: "ticket", isExpenseDocument: true }, supplier: { name: "Parking de prueba" },
  expense: { amount: 6.05, ivaPercent: 21, date: "2026-12-04", category: "Transporte", description: "Estacionamiento", paymentMethod: "Tarjeta" },
  confidence: 0.9, warnings: [],
};
let row: Record<string, unknown>;

// Model the guarded status transitions; Storage, Auth and the real filters are exercised in PostgreSQL acceptance.
function inboxTable() {
  const filters: Array<() => boolean> = [];
  let patch: Record<string, unknown> | undefined;
  const execute = () => {
    if (!filters.every(match => match())) return { data: null, error: null };
    if (patch) Object.assign(row, patch);
    return { data: { ...row }, error: null };
  };
  return {
    update(value: Record<string, unknown>) { patch = value; return this; },
    select() { return this; },
    eq(key: string, value: unknown) { filters.push(() => row[key] === value); return this; },
    is(key: string, value: unknown) { return this.eq(key, value); },
    in(key: string, values: string[]) { filters.push(() => values.includes(String(row[key]))); return this; },
    or(value: string) {
      const stale = value.split("updated_at.lt.")[1].replace(/\)$/, "");
      filters.push(() => row.status === "pending" || (row.status === "processing" && String(row.updated_at) < stale));
      return this;
    },
    maybeSingle: async () => execute(),
    then(resolve: (result: ReturnType<typeof execute>) => void) { resolve(execute()); },
  };
}

describe("normal Gastos AI processing after a durable mobile receipt", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.db.mockImplementation(inboxTable);
    mocks.unlimited.mockResolvedValue(false);
    mocks.consume.mockResolvedValue({ allowed: true });
    mocks.metadata.mockResolvedValue(metadata);
    mocks.original.mockResolvedValue(bytes);
    mocks.scan.mockResolvedValue({ data: scan });
    row = { id: context.id, user_id: context.userId, source: "mobile_camera", status: "pending", scan_error: null, scan_payload: null,
      attachment_hash: "sha256:" + metadata.sha256, attachment_size: bytes.length, attachment_content_type: metadata.mime_type };
  });

  it("passes the verified image to the normal scanner once and leaves its result pending for review", async () => {
    await Promise.all([analyzeMobileTicket(context), analyzeMobileTicket(context)]);
    expect(mocks.scan).toHaveBeenCalledExactlyOnceWith(bytes.toString("base64"), metadata.mime_type, expect.any(AbortSignal));
    expect(mocks.original).toHaveBeenCalledExactlyOnceWith(metadata);
    expect(mocks.consume).toHaveBeenCalledExactlyOnceWith(context.billingUserId);
    expect(row).toMatchObject({ status: "pending", scan_payload: scan, scan_error: null });
  });

  it("preserves the photo on a failed scan and only retries that failure on request", async () => {
    mocks.scan.mockRejectedValueOnce(new Error("reader busy"));
    await analyzeMobileTicket(context);
    expect(row).toMatchObject({ status: "pending", scan_payload: null, scan_error: expect.any(String) });
    await analyzeMobileTicket(context);
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    await analyzeMobileTicket(context, true);
    expect(row).toMatchObject({ status: "pending", scan_payload: scan });
  });

  it("recovers an interrupted read and never reopens a ticket reviewed during analysis", async () => {
    Object.assign(row, { status: "processing", updated_at: "2020-01-01T00:00:00.000Z" });
    mocks.unlimited.mockResolvedValue(true);
    mocks.scan.mockImplementation(async () => { row.status = "processed"; return { data: scan }; });
    await analyzeMobileTicket(context);
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: "processed", scan_payload: null });
  });
});
