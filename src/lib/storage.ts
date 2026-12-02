import { migrateCustomer } from "./customers";
import { isBrowserStorageQuotaError } from "./browser-storage-quota";
import { gzipSync, gunzipSync, strFromU8, strToU8 } from "fflate";
import {
  decodePackedGzipStorage,
  encodePackedGzipStorage,
  PACKED_GZIP_STORAGE_PREFIX,
} from "./packed-gzip-storage";
import { normalizeQuoteDocument } from "./quotes";
import { normalizeUserReminder } from "./reminder-team";
import { countersFromDocuments } from "./documents";
import { normalizeIvaSettings } from "./iva";
import { normalizeIrpfPercent } from "./taxes";
import { normalizeIrpfEstimatePolicy } from "./irpf-estimate-policy";
import { normalizeVatExempt } from "./vat-regime";
import { normalizeNumbering } from "./numbering";
import { normalizeDocumentPhrases } from "./document-phrases";
import { normalizeDocumentPaymentMethods } from "./document-payment-methods";
import { normalizeDocumentUnits } from "./document-units";
import { normalizeDocumentTemplate } from "./document-templates";
import { normalizeGooglePlacesSettings } from "./google-places";
import { normalizeVerifactuSettings } from "./verifactu/eligibility";
import { normalizeQuoteValidityDays } from "./quote-validity";
import { normalizeProductCatalogItem } from "./purchase-products";
import { normalizeProductFamilyMarkupSettings } from "./product-family-markups";
import { normalizeAppPreferences } from "./app-preferences";
import { normalizeBusinessFiscalProfile } from "./fiscal-profile";
import { normalizeTaxModelDiagnosticSession } from "./tax-model-diagnostic/profile";
import { normalizeFiscalAdvisoryModelPreferencesV1 } from "./fiscal-advisory-models/preferences";
import { normalizeAdvisorContact } from "./advisor-contact";
import {
  encodeFiscalNotificationsWorkspaceForStorageV2,
  parseFiscalNotificationsWorkspaceStorageEnvelopeV2,
  restoreFiscalNotificationsWorkspaceFromStorageV2,
} from "./fiscal-notifications/workspace-storage-envelope.v2";
import { parseFiscalNotificationsWorkspaceForPersistenceV1 } from "./fiscal-notifications/workspace-persistence.v1";
import { normalizeSupplierNif, supplierCompareKey } from "./suppliers";
import { normalizeRecurringExpense } from "./recurring-expenses";
import { normalizeExpenseOriginalArchiveOnExpense } from "./expense-original-archive";
import {
  enforceAppliedTestDocumentRetirements,
  normalizeTestDocumentRetirementBatches,
} from "./test-document-retirement-persistence";
import {
  mergePendingChanges,
  snapshotIntegrityMetadataChange,
} from "./cloud/diff";
import {
  buildDocumentPdfSnapshot,
  buildDocumentSnapshotSeal,
  deriveDocumentLifecycle,
  deriveIntegrityLock,
  deriveLegacySnapshotForReadOnly,
  inspectDocumentSnapshotsIntegrity,
  projectCanonicalSnapshotOntoDocument,
  stableStringifySnapshot,
  withDocumentSnapshotIntegritySignal,
} from "./document-integrity";
import { withDocumentRelationshipIntegritySignals } from "./document-integrity/relationships";
import { inspectAppIssuedDocumentRecovery } from "./document-integrity/app-issued-recovery";
import { hasAppIssuedRecoveryProtectionClaim } from "./document-integrity/app-issued-recovery-protection";
import {
  detectLegacyImportSource,
  inspectUsableHistoricalDocumentEvidence,
  projectLegacyImportSnapshotOntoDocument,
} from "./document-integrity/legacy-import-attestation";
import {
  DEMO_WORKSPACE_STORAGE_KEY,
  createDemoWorkspaceData,
  isDemoWorkspaceMode,
} from "./demo-workspace";
import type {
  AppData,
  BusinessProfile,
  Document,
  DocumentType,
  Expense,
  Supplier,
  SyncChange,
  UserReminder,
  WorkspaceIntegrityQuarantineEntry,
} from "./types";
import { DEFAULT_PROFILE, EMPTY_DATA } from "./types";
import {
  deletePersistedAppDataCache,
  readPersistedAppDataCache,
} from "./persisted-app-data-cache";
import { deletePersistedAppEntityShadow } from "./persisted-app-entity-shadow";
import {
  INDEXED_APP_DATA_PREFIX,
  hydrateIndexedAppData,
  parseIndexedAppData,
  prepareIndexedAppData,
  serializeIndexedAppData,
} from "./indexed-app-data-storage";

type NormalizedCentralInvoiceAuthorityEventsSyncState = NonNullable<
  AppData["centralInvoiceAuthorityEventsSync"]
>;
type NormalizedCentralInvoiceAuthorityEventsSyncLastResult = NonNullable<
  NormalizedCentralInvoiceAuthorityEventsSyncState["lastResult"]
>;
type NormalizedCentralInvoiceAuthorityEventsCursor = Exclude<
  NormalizedCentralInvoiceAuthorityEventsSyncState["cursor"],
  null
>;

const HISTORICAL_ARCHIVE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HISTORICAL_ARCHIVE_SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/u;

function migrateProfile(profile?: Partial<BusinessProfile>): BusinessProfile {
  return {
    ...DEFAULT_PROFILE,
    ...profile,
    commercialName: profile?.commercialName?.trim() ?? "",
    vatId: profile?.vatId?.trim().toUpperCase() ?? "",
    province: profile?.province?.trim() ?? "",
    country: profile?.country?.trim() ?? DEFAULT_PROFILE.country,
    website: profile?.website?.trim() ?? "",
    advisorContact: normalizeAdvisorContact(profile?.advisorContact),
    iva: normalizeIvaSettings(profile?.iva),
    irpfPercent: normalizeIrpfPercent(profile?.irpfPercent),
    irpfEstimatePolicy: normalizeIrpfEstimatePolicy(
      profile?.irpfEstimatePolicy,
    ),
    vatExempt: normalizeVatExempt(profile?.vatExempt),
    fiscalProfile: normalizeBusinessFiscalProfile(profile?.fiscalProfile),
    taxModelDiagnostic: normalizeTaxModelDiagnosticSession(
      profile?.taxModelDiagnostic,
    ),
    fiscalAdvisoryModelPreferences: normalizeFiscalAdvisoryModelPreferencesV1(
      profile?.fiscalAdvisoryModelPreferences,
    ),
    quoteValidityDays: normalizeQuoteValidityDays(profile?.quoteValidityDays),
    numbering: normalizeNumbering(profile?.numbering),
    verifactu: normalizeVerifactuSettings(profile?.verifactu),
    documentPhrases: normalizeDocumentPhrases(profile?.documentPhrases),
    documentPaymentMethods: normalizeDocumentPaymentMethods(
      profile?.documentPaymentMethods,
    ),
    documentUnits: normalizeDocumentUnits(profile?.documentUnits),
    documentTemplate: normalizeDocumentTemplate(profile?.documentTemplate),
    productFamilyMarkups: normalizeProductFamilyMarkupSettings(
      profile?.productFamilyMarkups,
    ),
    googlePlaces: normalizeGooglePlacesSettings(profile?.googlePlaces),
    appPreferences: normalizeAppPreferences(profile?.appPreferences),
  };
}

export const LEGACY_APP_DATA_STORAGE_KEY = "factura-autonomo-data";
const COMPRESSED_STORAGE_PREFIX = "factu-gzip-v1:";
const STORAGE_COMPRESSION_THRESHOLD = 750_000;

interface PersistedSnapshotCache {
  storage: Storage;
  storageKey: string;
  raw: string | null;
  parsed?: unknown;
  normalized?: AppData;
  normalizedTimestamp?: string;
  equivalentData?: AppData;
  equivalentDataTimestamp?: string;
}

let persistedSnapshotCache: PersistedSnapshotCache | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)),
    );
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function serializeStoredData(data: unknown): string {
  const serialized = JSON.stringify(data);
  if (serialized.length < STORAGE_COMPRESSION_THRESHOLD) return serialized;

  const compressed = gzipSync(strToU8(serialized), { level: 6 });
  return `${COMPRESSED_STORAGE_PREFIX}${bytesToBase64(compressed)}`;
}

function compactSerializedStoredData(serialized: string): string {
  const bytes = serialized.startsWith(COMPRESSED_STORAGE_PREFIX)
    ? base64ToBytes(serialized.slice(COMPRESSED_STORAGE_PREFIX.length))
    : gzipSync(strToU8(serialized), { level: 6 });
  return encodePackedGzipStorage(bytes);
}

function safeRejectedFiscalPayload(): Record<string, string> {
  return {
    status: "rejected",
    schema: "fiscal-notifications-privacy-workspace-v2",
  };
}

function persistedFiscalChange(
  change: SyncChange,
  basePayload?: unknown,
): SyncChange | null {
  if (change.entityType !== "fiscal_notifications_workspace") return change;
  if (change.deleted) {
    return {
      entityType: change.entityType,
      entityId: change.entityId,
      deleted: true,
      updatedAt: change.updatedAt,
    };
  }
  const envelope =
    parseFiscalNotificationsWorkspaceStorageEnvelopeV2(change.payload) ??
    encodeFiscalNotificationsWorkspaceForStorageV2(change.payload, basePayload);
  return envelope ? { ...change, payload: envelope } : null;
}

function fiscalPendingPayloadByKey(value: unknown): Map<string, unknown> {
  const result = new Map<string, unknown>();
  if (!isRecord(value) || !isRecord(value.meta)) return result;
  const pending = value.meta.pendingChanges;
  if (!Array.isArray(pending)) return result;
  for (const entry of pending) {
    if (
      isRecord(entry) &&
      entry.entityType === "fiscal_notifications_workspace" &&
      typeof entry.entityId === "string"
    ) {
      result.set(entry.entityId, entry.payload);
    }
  }
  return result;
}

/**
 * Proyección estructural usada por todos los bordes duraderos. El expediente
 * fiscal V1 solo vive en memoria; localStorage, backup y pendingChanges reciben
 * siempre el envelope V2 minimizado y versionado.
 */
export function projectAppDataForPersistence(
  data: AppData,
  baseValue?: unknown,
): unknown {
  const base = isRecord(baseValue) ? baseValue : undefined;
  const result: Record<string, unknown> = { ...data };
  let canonicalFiscalEnvelope: ReturnType<
    typeof encodeFiscalNotificationsWorkspaceForStorageV2
  > = null;
  if (data.fiscalNotificationsWorkspace) {
    const envelope = encodeFiscalNotificationsWorkspaceForStorageV2(
      data.fiscalNotificationsWorkspace,
      base?.fiscalNotificationsWorkspace,
    );
    if (!envelope)
      throw new Error("fiscal_workspace_privacy_projection_failed");
    canonicalFiscalEnvelope = envelope;
    result.fiscalNotificationsWorkspace = envelope;
  } else {
    delete result.fiscalNotificationsWorkspace;
  }

  if (data.meta) {
    const basePending = fiscalPendingPayloadByKey(baseValue);
    const pendingChanges = data.meta.pendingChanges?.map((change) => {
      const projected = persistedFiscalChange(
        change,
        basePending.get(change.entityId),
      );
      if (projected) return projected;

      // pendingChanges es una cola derivada del expediente canónico. Clientes
      // anteriores pudieron dejar aquí un workspace V1 o un envelope ya
      // reemplazado que el contrato V2 actual no puede volver a proyectar. No
      // se copia ni se relaja ese payload: se sustituye por la proyección
      // privada, ya validada, del expediente que se está guardando. Así una
      // referencia de sincronización obsoleta no bloquea la ficha local.
      if (
        change.entityType === "fiscal_notifications_workspace" &&
        !change.deleted &&
        canonicalFiscalEnvelope
      ) {
        return {
          entityType: change.entityType,
          entityId: change.entityId,
          deleted: false,
          payload: canonicalFiscalEnvelope,
          updatedAt: change.updatedAt,
        } satisfies SyncChange;
      }
      throw new Error("fiscal_pending_change_privacy_projection_failed");
    });
    result.meta = {
      ...data.meta,
      ...(pendingChanges ? { pendingChanges } : {}),
    };
  }

  if (Array.isArray(data.workspaceIntegrityQuarantine)) {
    result.workspaceIntegrityQuarantine = data.workspaceIntegrityQuarantine.map(
      (entry) =>
        /fiscalNotifications|fiscal_notifications/iu.test(entry.collection)
          ? { ...entry, rawValue: safeRejectedFiscalPayload() }
          : entry,
    );
  }
  return result;
}

function needsBaseAwareFiscalProjection(data: AppData): boolean {
  if (data.fiscalNotificationsWorkspace) return true;
  return Boolean(
    data.meta?.pendingChanges?.some(
      (change) =>
        change.entityType === "fiscal_notifications_workspace" &&
        !change.deleted,
    ),
  );
}

export function parseStoredData(raw: string, storageKey?: string): unknown {
  if (raw.startsWith(INDEXED_APP_DATA_PREFIX)) return parseIndexedAppData(raw, storageKey);
  if (raw.startsWith(PACKED_GZIP_STORAGE_PREFIX)) {
    return JSON.parse(strFromU8(gunzipSync(decodePackedGzipStorage(raw))));
  }
  if (!raw.startsWith(COMPRESSED_STORAGE_PREFIX)) return JSON.parse(raw);

  const encoded = raw.slice(COMPRESSED_STORAGE_PREFIX.length);
  const serialized = strFromU8(gunzipSync(base64ToBytes(encoded)));
  return JSON.parse(serialized);
}

function currentStorageKey(storageKey?: string): string {
  return (
    storageKey ??
    (isDemoWorkspaceMode()
      ? DEMO_WORKSPACE_STORAGE_KEY
      : LEGACY_APP_DATA_STORAGE_KEY)
  );
}

function matchingPersistedSnapshotCache(
  storage: Storage,
  storageKey: string,
  raw: string | null,
): PersistedSnapshotCache | null {
  const cached = persistedSnapshotCache;
  return cached &&
    cached.storage === storage &&
    cached.storageKey === storageKey &&
    cached.raw === raw
    ? cached
    : null;
}

function rememberPersistedSnapshot(
  storage: Storage,
  storageKey: string,
  raw: string | null,
  values: Pick<
    PersistedSnapshotCache,
    "parsed" | "normalized" | "equivalentData"
  >,
): PersistedSnapshotCache {
  persistedSnapshotCache = {
    storage,
    storageKey,
    raw,
    ...values,
    ...(values.normalized
      ? { normalizedTimestamp: getDataTimestamp(values.normalized) }
      : {}),
    ...(values.equivalentData
      ? {
          equivalentDataTimestamp: getDataTimestamp(values.equivalentData),
        }
      : {}),
  };
  return persistedSnapshotCache;
}

function cachedNormalizedSnapshot(
  cached: PersistedSnapshotCache | null,
): AppData | null {
  if (
    !cached?.normalized ||
    cached.normalizedTimestamp !== getDataTimestamp(cached.normalized)
  ) {
    return null;
  }
  return cached.normalized;
}

function readCachedParsedStoredData(
  storage: Storage,
  storageKey: string,
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  const cached = matchingPersistedSnapshotCache(storage, storageKey, raw);
  if (cached && Object.hasOwn(cached, "parsed")) {
    return { ok: true, value: cached.parsed };
  }

  try {
    const parsed = parseStoredData(raw, storageKey);
    persistedSnapshotCache = {
      ...(cached ?? { storage, storageKey, raw }),
      parsed,
    };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

export interface NormalizeLoadedDataOptions {
  legacyBackfillDocumentIds?: ReadonlySet<string>;
}

function hasAcceptedVerifactuStatus(doc: Document): boolean {
  return (
    doc.verifactu?.status === "registered" ||
    doc.verifactu?.status === "test_registered"
  );
}

/**
 * Los clientes antiguos podían persistir un éxito local/simulado sin indicar
 * su procedencia. Se conserva esa evidencia, pero nunca se eleva a confirmación
 * de servidor ni se usa para fabricar a posteriori el snapshot que falta.
 */
function preclassifyLegacyVerifactuDocument(doc: Document): Document {
  if (!hasAcceptedVerifactuStatus(doc)) return doc;

  const classified: Document = doc.verifactuPersistence
    ? doc
    : { ...doc, verifactuPersistence: "legacy_unverified" };

  if (classified.documentSnapshot) return classified;

  return {
    ...classified,
    snapshotIntegrityRequired: true,
  };
}

function blockDocumentAfterMigrationFailure(doc: Document): Document {
  const signaled = withDocumentSnapshotIntegritySignal({
    ...doc,
    snapshotIntegrityRequired: true,
    documentLifecycle:
      doc.documentLifecycle === "canceled" || doc.status === "anulada"
        ? "canceled"
        : "issued",
    integrityLock: "locked",
  });
  const issues = new Set(signaled.snapshotIntegrity?.issues ?? []);
  issues.add("document_snapshot_invalid");
  return {
    ...signaled,
    snapshotIntegrity: {
      status: "blocked",
      issues: [...issues],
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isCentralInvoiceAuthorityEventsCursor(
  value: unknown,
): value is NormalizedCentralInvoiceAuthorityEventsCursor {
  return (
    isRecord(value) &&
    typeof value.afterCreatedAt === "string" &&
    Number.isFinite(Date.parse(value.afterCreatedAt)) &&
    typeof value.afterEventId === "string" &&
    value.afterEventId.trim().length > 0
  );
}

function isCentralInvoiceAuthorityEventsLastStatus(value: unknown): boolean {
  return value === "ok" || value === "conflict" || value === "error";
}

function optionalStringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function normalizeCentralInvoiceAuthorityEventsSync(
  value: unknown,
  quarantine: WorkspaceIntegrityQuarantineEntry[],
): AppData["centralInvoiceAuthorityEventsSync"] | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    quarantine.push({
      collection: "centralInvoiceAuthorityEventsSync",
      reason: "malformed_record",
      rawValue: value,
    });
    return undefined;
  }

  const cursorValue = value.cursor;
  const cursor =
    cursorValue === null
      ? null
      : isCentralInvoiceAuthorityEventsCursor(cursorValue)
        ? cursorValue
        : undefined;
  const lastResult = value.lastResult;
  let normalizedLastResult:
    | NormalizedCentralInvoiceAuthorityEventsSyncLastResult
    | null
    | undefined;
  if (lastResult === undefined) {
    normalizedLastResult = undefined;
  } else if (
    isRecord(lastResult) &&
    lastResult.schemaVersion === 1 &&
    isCentralInvoiceAuthorityEventsLastStatus(lastResult.status) &&
    typeof lastResult.checkedAt === "string" &&
    Number.isFinite(Date.parse(lastResult.checkedAt)) &&
    Number.isInteger(lastResult.pulledEvents) &&
    Number.isInteger(lastResult.appliedEvents) &&
    Number.isInteger(lastResult.skippedEvents) &&
    Number.isInteger(lastResult.conflictEvents) &&
    isOptionalString(lastResult.code) &&
    isOptionalString(lastResult.message) &&
    (lastResult.serverNextCursor === undefined ||
      lastResult.serverNextCursor === null ||
      isCentralInvoiceAuthorityEventsCursor(lastResult.serverNextCursor))
  ) {
    const code = optionalStringValue(lastResult.code);
    const message = optionalStringValue(lastResult.message);
    const serverNextCursor =
      lastResult.serverNextCursor === undefined
        ? undefined
        : lastResult.serverNextCursor === null
          ? null
          : lastResult.serverNextCursor;
    normalizedLastResult = {
      schemaVersion: 1,
      status:
        lastResult.status as NormalizedCentralInvoiceAuthorityEventsSyncLastResult["status"],
      checkedAt: lastResult.checkedAt,
      pulledEvents: lastResult.pulledEvents as number,
      appliedEvents: lastResult.appliedEvents as number,
      skippedEvents: lastResult.skippedEvents as number,
      conflictEvents: lastResult.conflictEvents as number,
      ...(code ? { code } : {}),
      ...(message ? { message } : {}),
      ...(serverNextCursor !== undefined ? { serverNextCursor } : {}),
    };
  } else {
    normalizedLastResult = null;
  }

  if (
    value.schemaVersion !== 1 ||
    value.source !== "central_invoice_authority_events" ||
    cursor === undefined ||
    normalizedLastResult === null ||
    !isOptionalString(value.lastCheckedAt) ||
    !isOptionalString(value.lastAppliedAt) ||
    !isOptionalString(value.lastConflictAt) ||
    !isOptionalString(value.lastErrorAt)
  ) {
    quarantine.push({
      collection: "centralInvoiceAuthorityEventsSync",
      reason: "malformed_record",
      rawValue: value,
    });
    return undefined;
  }

  const lastCheckedAt = optionalStringValue(value.lastCheckedAt);
  const lastAppliedAt = optionalStringValue(value.lastAppliedAt);
  const lastConflictAt = optionalStringValue(value.lastConflictAt);
  const lastErrorAt = optionalStringValue(value.lastErrorAt);

  return {
    schemaVersion: 1,
    source: "central_invoice_authority_events",
    cursor,
    ...(lastCheckedAt ? { lastCheckedAt } : {}),
    ...(lastAppliedAt ? { lastAppliedAt } : {}),
    ...(lastConflictAt ? { lastConflictAt } : {}),
    ...(lastErrorAt ? { lastErrorAt } : {}),
    ...(normalizedLastResult ? { lastResult: normalizedLastResult } : {}),
  };
}

function normalizeHistoricalWorkspaceArchiveReceipt(
  value: unknown,
  quarantine: WorkspaceIntegrityQuarantineEntry[],
): AppData["historicalWorkspaceArchiveReceipt"] | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    value.schema !== "CENTRAL_WORKSPACE_HISTORICAL_ARCHIVE_RECEIPT_V1" ||
    typeof value.archiveId !== "string" ||
    !HISTORICAL_ARCHIVE_UUID_PATTERN.test(value.archiveId) ||
    typeof value.manifestHash !== "string" ||
    !HISTORICAL_ARCHIVE_SHA256_PATTERN.test(value.manifestHash) ||
    typeof value.documentCount !== "number" ||
    !Number.isInteger(value.documentCount) ||
    value.documentCount < 1 ||
    value.documentCount > 10_000 ||
    typeof value.appliedAt !== "string" ||
    !Number.isFinite(Date.parse(value.appliedAt))
  ) {
    quarantine.push({
      collection: "historicalWorkspaceArchiveReceipt",
      reason: "malformed_record",
      rawValue: value,
    });
    return undefined;
  }
  return {
    schema: "CENTRAL_WORKSPACE_HISTORICAL_ARCHIVE_RECEIPT_V1",
    archiveId: value.archiveId,
    manifestHash: value.manifestHash,
    documentCount: value.documentCount,
    appliedAt: value.appliedAt,
  };
}

function normalizeRecordCollection<T>(input: {
  rawValue: unknown;
  collection: string;
  quarantine: WorkspaceIntegrityQuarantineEntry[];
  isValid: (value: Record<string, unknown>) => boolean;
  normalize: (value: Record<string, unknown>) => T;
}): T[] {
  if (input.rawValue === undefined) return [];
  if (!Array.isArray(input.rawValue)) {
    input.quarantine.push({
      collection: input.collection,
      reason: "malformed_collection",
      rawValue: input.rawValue,
    });
    return [];
  }

  return input.rawValue.flatMap((value, index) => {
    if (!isRecord(value) || !input.isValid(value)) {
      input.quarantine.push({
        collection: input.collection,
        index,
        reason: "malformed_record",
        rawValue: value,
      });
      return [];
    }
    try {
      return [input.normalize(value)];
    } catch {
      input.quarantine.push({
        collection: input.collection,
        index,
        reason: "malformed_record",
        rawValue: value,
      });
      return [];
    }
  });
}

function isIsoDateString(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isNormalizableDocument(value: unknown): value is Document {
  if (!isRecord(value)) return false;
  const client = value.client;
  const items = value.items;
  return Boolean(
    typeof value.id === "string" &&
    value.id.trim() &&
    (value.type === "factura" ||
      value.type === "presupuesto" ||
      value.type === "recibo") &&
    typeof value.number === "string" &&
    value.number.trim() &&
    isIsoDateString(value.date) &&
    isRecord(client) &&
    typeof client.name === "string" &&
    Array.isArray(items) &&
    items.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.description === "string" &&
        typeof item.quantity === "number" &&
        Number.isFinite(item.quantity) &&
        typeof item.unitPrice === "number" &&
        Number.isFinite(item.unitPrice) &&
        typeof item.ivaPercent === "number" &&
        Number.isFinite(item.ivaPercent),
    ) &&
    typeof value.status === "string" &&
    [
      "borrador",
      "enviado",
      "aceptado",
      "rechazado",
      "pagado",
      "vencido",
      "rectificada",
      "anulada",
    ].includes(value.status) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string",
  );
}

function quarantineMalformedDocument(value: unknown, index: number): Document {
  const record = isRecord(value) ? value : {};
  const clientRecord = isRecord(record.client) ? record.client : {};
  const validStatuses = new Set<Document["status"]>([
    "borrador",
    "enviado",
    "aceptado",
    "rechazado",
    "pagado",
    "vencido",
    "rectificada",
    "anulada",
  ]);
  const status = validStatuses.has(record.status as Document["status"])
    ? (record.status as Document["status"])
    : "enviado";
  const type =
    record.type === "presupuesto" || record.type === "recibo"
      ? record.type
      : "factura";
  const items = Array.isArray(record.items)
    ? record.items.flatMap((item, itemIndex) => {
        if (!isRecord(item)) return [];
        const quantity = Number(item.quantity);
        const unitPrice = Number(item.unitPrice);
        const ivaPercent = Number(item.ivaPercent);
        if (
          !Number.isFinite(quantity) ||
          !Number.isFinite(unitPrice) ||
          !Number.isFinite(ivaPercent)
        ) {
          return [];
        }
        return [
          {
            id:
              typeof item.id === "string"
                ? item.id
                : `blocked-line-${index + 1}-${itemIndex + 1}`,
            description:
              typeof item.description === "string"
                ? item.description
                : "Línea no legible",
            quantity,
            unit: typeof item.unit === "string" ? item.unit : undefined,
            unitPrice,
            ivaPercent,
          },
        ];
      })
    : [];
  const fallbackTimestamp = "1970-01-01T00:00:00.000Z";
  const existingQuarantine = isRecord(record.integrityQuarantine)
    ? record.integrityQuarantine
    : null;
  const integrityQuarantine =
    existingQuarantine?.reason === "malformed_document" &&
    Object.prototype.hasOwnProperty.call(existingQuarantine, "rawDocument")
      ? existingQuarantine
      : {
          reason: "malformed_document" as const,
          rawDocument: value,
        };

  return {
    ...record,
    id:
      typeof record.id === "string" && record.id.trim()
        ? record.id
        : `blocked-invalid-document-${index + 1}`,
    type,
    number:
      typeof record.number === "string" && record.number.trim()
        ? record.number
        : `BLOQUEADO-${index + 1}`,
    date: isIsoDateString(record.date) ? record.date : "1970-01-01",
    client: {
      ...clientRecord,
      name:
        typeof clientRecord.name === "string" && clientRecord.name.trim()
          ? clientRecord.name
          : "Documento no legible",
    },
    items,
    status,
    createdAt:
      typeof record.createdAt === "string"
        ? record.createdAt
        : fallbackTimestamp,
    updatedAt:
      typeof record.updatedAt === "string"
        ? record.updatedAt
        : fallbackTimestamp,
    snapshotIntegrityRequired: true,
    integrityQuarantine,
    documentLifecycle: status === "anulada" ? "canceled" : "issued",
    integrityLock: "locked",
  } as Document;
}

export function normalizeLoadedData(
  parsedInput: Partial<AppData> | unknown,
  options: NormalizeLoadedDataOptions = {},
): AppData {
  const parsed = (isRecord(parsedInput) ? parsedInput : {}) as Partial<AppData>;
  const workspaceIntegrityQuarantine: WorkspaceIntegrityQuarantineEntry[] = [];
  if (!isRecord(parsedInput)) {
    workspaceIntegrityQuarantine.push({
      collection: "workspace",
      reason: "malformed_collection",
      rawValue: parsedInput,
    });
  }
  if (Array.isArray(parsed.workspaceIntegrityQuarantine)) {
    parsed.workspaceIntegrityQuarantine.forEach((entry, index) => {
      if (
        isRecord(entry) &&
        typeof entry.collection === "string" &&
        (entry.reason === "malformed_collection" ||
          entry.reason === "malformed_record") &&
        Object.prototype.hasOwnProperty.call(entry, "rawValue")
      ) {
        workspaceIntegrityQuarantine.push(
          entry as unknown as WorkspaceIntegrityQuarantineEntry,
        );
      } else {
        workspaceIntegrityQuarantine.push({
          collection: "workspaceIntegrityQuarantine",
          index,
          reason: "malformed_record",
          rawValue: entry,
        });
      }
    });
  } else if (parsed.workspaceIntegrityQuarantine !== undefined) {
    workspaceIntegrityQuarantine.push({
      collection: "workspaceIntegrityQuarantine",
      reason: "malformed_collection",
      rawValue: parsed.workspaceIntegrityQuarantine,
    });
  }
  const normalizedRetirementBatches = normalizeTestDocumentRetirementBatches(
    parsed.testDocumentRetirementBatches,
  );
  for (const invalid of normalizedRetirementBatches.invalidEntries) {
    workspaceIntegrityQuarantine.push({
      collection: "testDocumentRetirementBatches",
      index: invalid.index >= 0 ? invalid.index : undefined,
      reason: invalid.index >= 0 ? "malformed_record" : "malformed_collection",
      rawValue: invalid.rawValue,
    });
  }
  let profile: BusinessProfile;
  if (parsed.profile !== undefined && !isRecord(parsed.profile)) {
    workspaceIntegrityQuarantine.push({
      collection: "profile",
      reason: "malformed_record",
      rawValue: parsed.profile,
    });
    profile = migrateProfile();
  } else {
    try {
      profile = migrateProfile(
        parsed.profile as Partial<BusinessProfile> | undefined,
      );
    } catch {
      workspaceIntegrityQuarantine.push({
        collection: "profile",
        reason: "malformed_record",
        rawValue: parsed.profile,
      });
      profile = migrateProfile();
    }
  }
  const firstIntegrityMigration = parsed.snapshotIntegrityVersion !== 1;
  const migrationTimestamp = new Date().toISOString();
  const migratedDocuments: Document[] = [];
  const rawDocuments: unknown[] = Array.isArray(parsed.documents)
    ? parsed.documents
    : parsed.documents === undefined
      ? []
      : [parsed.documents];
  const normalizedDocuments = rawDocuments.map((document, index) => {
    try {
      if (!isNormalizableDocument(document)) {
        throw new Error("Documento persistido no normalizable");
      }
      // A recovery attestation owns its exact evidence. It must reach the
      // dedicated fail-closed branch below without legacy preclassification.
      const persisted = hasAppIssuedRecoveryProtectionClaim(document)
        ? document
        : preclassifyLegacyVerifactuDocument(document);
      const explicitLegacyImport =
        options.legacyBackfillDocumentIds?.has(persisted.id) === true;
      const knownPersistentImportSource = Boolean(
        detectLegacyImportSource(persisted),
      );
      const mayRunFirstIntegrityBackfill =
        firstIntegrityMigration &&
        !persisted.issuedAt &&
        !knownPersistentImportSource;
      const mayRunFirstSealMigration =
        firstIntegrityMigration && !knownPersistentImportSource;
      const normalized = normalizeQuoteDocument(
        normalizeHistoricalDocument(
          persisted,
          profile,
          explicitLegacyImport || mayRunFirstIntegrityBackfill,
          explicitLegacyImport || mayRunFirstSealMigration,
        ),
      );
      if (!persisted.snapshotSeal && normalized.snapshotSeal) {
        migratedDocuments.push(normalized);
      }
      return normalized;
    } catch {
      // Un registro defectuoso queda visible y bloqueado; nunca invalida el
      // resto del workspace ni se descarta durante la rehidratación.
      return blockDocumentAfterMigrationFailure(
        quarantineMalformedDocument(document, index),
      );
    }
  });
  const documents =
    withDocumentRelationshipIntegritySignals(normalizedDocuments);
  const migrationChanges: SyncChange[] = migratedDocuments.map((document) => ({
    entityType: "document",
    entityId: document.id,
    deleted: false,
    payload: document,
    updatedAt: migrationTimestamp,
  }));
  if (firstIntegrityMigration || migrationChanges.length > 0) {
    migrationChanges.push(snapshotIntegrityMetadataChange(migrationTimestamp));
  }
  const parsedMeta = isRecord(parsed.meta)
    ? (parsed.meta as unknown as NonNullable<AppData["meta"]>)
    : undefined;
  if (parsed.meta !== undefined && !parsedMeta) {
    workspaceIntegrityQuarantine.push({
      collection: "meta",
      reason: "malformed_record",
      rawValue: parsed.meta,
    });
  }
  const parsedPendingChanges = normalizeRecordCollection<SyncChange>({
    rawValue: parsedMeta?.pendingChanges,
    collection: "meta.pendingChanges",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.entityType === "string" &&
      typeof value.entityId === "string" &&
      typeof value.deleted === "boolean" &&
      typeof value.updatedAt === "string",
    normalize: (value) => value as unknown as SyncChange,
  });
  const pendingChanges = parsedPendingChanges.flatMap((change) => {
    const normalized = persistedFiscalChange(change);
    if (normalized) return [normalized];
    workspaceIntegrityQuarantine.push({
      collection: "meta.pendingChanges.fiscal_notifications_workspace",
      reason: "malformed_record",
      rawValue: safeRejectedFiscalPayload(),
    });
    return [];
  });
  const baseMeta = parsedMeta
    ? {
        ...parsedMeta,
        pendingChanges:
          pendingChanges.length > 0 || parsedMeta.pendingChanges
            ? pendingChanges
            : undefined,
      }
    : undefined;
  const meta =
    migrationChanges.length > 0
      ? {
          ...baseMeta,
          lastModified: migrationTimestamp,
          pendingChanges: mergePendingChanges(pendingChanges, migrationChanges),
        }
      : baseMeta;
  const customers = normalizeRecordCollection<AppData["customers"][number]>({
    rawValue: parsed.customers,
    collection: "customers",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" && typeof value.name === "string",
    normalize: (value) =>
      migrateCustomer(value as unknown as AppData["customers"][number]),
  });
  const recurringExpenses = normalizeRecordCollection<
    AppData["recurringExpenses"][number]
  >({
    rawValue: parsed.recurringExpenses,
    collection: "recurringExpenses",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" &&
      typeof value.supplierName === "string" &&
      typeof value.description === "string" &&
      typeof value.amount === "number" &&
      typeof value.ivaPercent === "number" &&
      typeof value.startDate === "string" &&
      isRecord(value.duration),
    normalize: (value) =>
      normalizeRecurringExpense(
        value as unknown as AppData["recurringExpenses"][number],
      ),
  });
  const userReminders = normalizeRecordCollection<UserReminder>({
    rawValue: parsed.userReminders,
    collection: "userReminders",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" &&
      typeof value.text === "string" &&
      isRecord(value.link),
    normalize: (value) =>
      normalizeUserReminder(value as unknown as UserReminder),
  });
  const products = normalizeRecordCollection<AppData["products"][number]>({
    rawValue: parsed.products,
    collection: "products",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" && typeof value.name === "string",
    normalize: (value) =>
      normalizeProductCatalogItem(
        value as unknown as AppData["products"][number],
      ),
  });
  const suppliers = normalizeRecordCollection<Supplier>({
    rawValue: parsed.suppliers,
    collection: "suppliers",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" &&
      typeof value.name === "string" &&
      isOptionalString(value.nif),
    normalize: (value) => value as unknown as Supplier,
  });
  const normalizedExpenses = normalizeRecordCollection<Expense>({
    rawValue: parsed.expenses,
    collection: "expenses",
    quarantine: workspaceIntegrityQuarantine,
    isValid: (value) =>
      typeof value.id === "string" &&
      typeof value.date === "string" &&
      typeof value.supplierName === "string" &&
      typeof value.description === "string" &&
      typeof value.amount === "number" &&
      typeof value.ivaPercent === "number",
    normalize: (value) =>
      normalizeExpenseOriginalArchiveOnExpense(value as unknown as Expense),
  });
  const expenses = linkLooseExpensesToExistingSuppliers(
    normalizedExpenses,
    suppliers,
  );
  const persistedFiscalEnvelope =
    parsed.fiscalNotificationsWorkspace === undefined
      ? null
      : (parseFiscalNotificationsWorkspaceStorageEnvelopeV2(
          parsed.fiscalNotificationsWorkspace,
        ) ??
        (() => {
          const legacy = parseFiscalNotificationsWorkspaceForPersistenceV1(
            parsed.fiscalNotificationsWorkspace,
          );
          return legacy
            ? encodeFiscalNotificationsWorkspaceForStorageV2(legacy)
            : null;
        })());
  const fiscalNotificationsWorkspace = persistedFiscalEnvelope
    ? (restoreFiscalNotificationsWorkspaceFromStorageV2(
        persistedFiscalEnvelope,
        persistedFiscalEnvelope.workspace.ownerScope,
      ) ?? undefined)
    : undefined;
  if (
    parsed.fiscalNotificationsWorkspace !== undefined &&
    fiscalNotificationsWorkspace === undefined
  ) {
    workspaceIntegrityQuarantine.push({
      collection: "fiscalNotificationsWorkspace",
      reason: "malformed_record",
      rawValue: safeRejectedFiscalPayload(),
    });
  }
  const documentCounters = countersFromDocuments(
    documents,
    profile.numbering.year,
    profile.numbering,
  );
  const centralInvoiceAuthorityEventsSync =
    normalizeCentralInvoiceAuthorityEventsSync(
      parsed.centralInvoiceAuthorityEventsSync,
      workspaceIntegrityQuarantine,
    );
  const historicalWorkspaceArchiveReceipt =
    normalizeHistoricalWorkspaceArchiveReceipt(
      parsed.historicalWorkspaceArchiveReceipt,
      workspaceIntegrityQuarantine,
    );
  const parsedCounters: Record<string, unknown> = isRecord(parsed.counters)
    ? parsed.counters
    : {};
  const normalized: AppData = {
    ...EMPTY_DATA,
    ...parsed,
    profile,
    customers,
    recurringExpenses,
    userReminders,
    products,
    suppliers,
    expenses,
    documents,
    centralInvoiceAuthorityEventsSync,
    historicalWorkspaceArchiveReceipt,
    testDocumentRetirementBatches: normalizedRetirementBatches.batches,
    fiscalNotificationsWorkspace,
    snapshotIntegrityVersion: 1,
    workspaceIntegrityQuarantine:
      workspaceIntegrityQuarantine.length > 0
        ? workspaceIntegrityQuarantine
        : undefined,
    counters: {
      factura: Math.max(
        documentCounters.factura,
        Number(parsedCounters.factura) || 0,
      ),
      factura_rectificativa: Math.max(
        documentCounters.factura_rectificativa,
        Number(parsedCounters.factura_rectificativa) || 0,
      ),
      presupuesto: Math.max(
        documentCounters.presupuesto,
        Number(parsedCounters.presupuesto) || 0,
      ),
      recibo: Math.max(
        documentCounters.recibo,
        Number(parsedCounters.recibo) || 0,
      ),
    },
    meta,
  };
  return enforceAppliedTestDocumentRetirements(normalized);
}

function linkLooseExpensesToExistingSuppliers(
  expenses: Expense[],
  suppliers: Supplier[],
): Expense[] {
  if (expenses.length === 0 || suppliers.length === 0) return expenses;

  const suppliersByNif = new Map<string, Supplier>();
  const suppliersByName = new Map<string, Supplier>();
  for (const supplier of suppliers) {
    const nif = normalizeSupplierNif(supplier.nif);
    if (nif && !suppliersByNif.has(nif)) {
      suppliersByNif.set(nif, supplier);
    }

    const name = supplierCompareKey(supplier.name);
    if (name && !suppliersByName.has(name)) {
      suppliersByName.set(name, supplier);
    }
  }

  return expenses.map((expense) => {
    if (expense.supplierId) return expense;

    const supplierNif = normalizeSupplierNif(
      expense.purchaseDocument?.supplierNif,
    );
    const supplier =
      (supplierNif ? suppliersByNif.get(supplierNif) : undefined) ??
      suppliersByName.get(supplierCompareKey(expense.supplierName));

    if (!supplier) return expense;

    return {
      ...expense,
      supplierId: supplier.id,
      supplierName: supplier.name,
    };
  });
}

function shouldBackfillHistoricalSnapshot(doc: Document): boolean {
  if (doc.documentSnapshot) return false;
  if (doc.snapshotIntegrityRequired) return false;
  if (doc.type !== "factura" && doc.type !== "recibo") return false;
  return deriveDocumentLifecycle(doc) !== "draft";
}

function isRecoverableLegacyRectificationDraft(doc: Document): boolean {
  if (!doc.rectification || doc.status !== "borrador") return false;
  if (doc.number.trim().toUpperCase() !== "BORRADOR") return false;
  if (
    doc.verifactu ||
    doc.verifactuPersistence ||
    doc.issuedAt ||
    doc.sentAt ||
    doc.paidAt ||
    doc.acceptedAt ||
    doc.deliveryStatus === "sent" ||
    doc.paymentStatus === "paid" ||
    doc.paymentStatus === "overdue" ||
    doc.acceptanceStatus === "accepted" ||
    doc.acceptanceStatus === "rejected" ||
    doc.documentLifecycle === "canceled" ||
    doc.snapshotSeal ||
    doc.snapshotIntegrityRequired
  ) {
    return false;
  }
  return (
    !doc.documentSnapshot || doc.documentSnapshot.source === "legacy_backfill"
  );
}

function normalizeDocumentIntegrityState(
  doc: Document,
  requirements: Parameters<typeof withDocumentSnapshotIntegritySignal>[1] = {},
): Document {
  const signaled = withDocumentSnapshotIntegritySignal(doc, requirements);
  if (
    signaled.documentSnapshot &&
    signaled.pdfSnapshot &&
    signaled.snapshotSeal &&
    inspectDocumentSnapshotsIntegrity(signaled).ok
  ) {
    return projectCanonicalSnapshotOntoDocument(signaled);
  }
  return signaled;
}

const REVALIDATABLE_LEGACY_ATTESTATION_ISSUES = new Set([
  "document_snapshot_missing",
  "pdf_snapshot_missing",
  "snapshot_seal_missing",
  "legacy_import_attestation_invalid",
  "document_relationship_invalid",
]);

function canRevalidateLegacyAttestationSignal(document: Document): boolean {
  const signal = document.snapshotIntegrity;
  if (!signal) return true;
  return Boolean(
    signal.status === "blocked" &&
    signal.issues.length > 0 &&
    signal.issues.every((issue) =>
      REVALIDATABLE_LEGACY_ATTESTATION_ISSUES.has(issue),
    ),
  );
}

function normalizeHistoricalDocument(
  doc: Document,
  profile: BusinessProfile,
  allowLegacySnapshotBackfill: boolean,
  allowLegacySealMigration: boolean,
): Document {
  if (hasAppIssuedRecoveryProtectionClaim(doc)) {
    const recovery = inspectAppIssuedDocumentRecovery(doc);
    // `rolled_back` sigue siendo una atestación íntegra e inactiva. Se conserva
    // tal cual para que el usuario pueda volver a previsualizar/aplicar; el
    // validador de relaciones mantiene sus efectos financieros bloqueados.
    if (recovery.ok) return doc;

    // Preserve every persisted field byte-semantically. `snapshotIntegrity` is
    // derived/replaceable and is the only slot amended to keep corrupt
    // recovery claims fail-closed. In particular, load never
    // backfills snapshots, PDF settings or seals for this branch.
    return {
      ...doc,
      snapshotIntegrity: {
        status: "blocked",
        issues: [
          ...new Set([
            ...(doc.snapshotIntegrity?.issues ?? []),
            "app_issued_recovery_invalid" as const,
          ]),
        ],
      },
    };
  }

  if (
    allowLegacySnapshotBackfill &&
    allowLegacySealMigration &&
    !doc.snapshotSeal &&
    isRecoverableLegacyRectificationDraft(doc)
  ) {
    return normalizeDocumentIntegrityState({
      ...doc,
      issuer: undefined,
      documentSnapshot: undefined,
      pdfSnapshot: undefined,
      snapshotSeal: undefined,
      snapshotIntegrityRequired: undefined,
      snapshotIntegrity: undefined,
      documentLifecycle: "draft",
      integrityLock: "unlocked",
      deliveryStatus: undefined,
      paymentStatus: undefined,
      acceptanceStatus: undefined,
      issuedAt: undefined,
      sentAt: undefined,
      paidAt: undefined,
      acceptedAt: undefined,
    });
  }

  if (doc.legacyImportAttestation) {
    const mayClearRolloutSignal = canRevalidateLegacyAttestationSignal(doc);
    const attestationCandidate: Document = {
      ...doc,
      snapshotIntegrity: mayClearRolloutSignal
        ? undefined
        : doc.snapshotIntegrity,
    };
    const attestation =
      inspectUsableHistoricalDocumentEvidence(attestationCandidate);
    if (attestation.ok) {
      return projectLegacyImportSnapshotOntoDocument(attestationCandidate);
    }
    const signaled = normalizeDocumentIntegrityState({
      ...doc,
      documentLifecycle: deriveDocumentLifecycle(doc),
      integrityLock: "locked",
    });
    return {
      ...signaled,
      snapshotIntegrity: {
        status: "blocked",
        issues: [
          ...new Set([
            ...(doc.snapshotIntegrity?.issues ?? []),
            ...(signaled.snapshotIntegrity?.issues ?? []),
            "legacy_import_attestation_invalid" as const,
          ]),
        ],
      },
    };
  }

  const loadedIntegrity = inspectDocumentSnapshotsIntegrity(doc);
  if (!loadedIntegrity.ok) {
    // Conserva exactamente la evidencia persistida. Cargar detecta una
    // corrupción, pero nunca la hace parecer válida reconstruyéndola.
    return normalizeDocumentIntegrityState({
      ...doc,
      documentLifecycle: deriveDocumentLifecycle(doc),
      integrityLock: deriveIntegrityLock(doc),
    });
  }

  const lifecycle = deriveDocumentLifecycle(doc);
  const integrityLock = deriveIntegrityLock(doc);

  if (doc.documentSnapshot && !doc.pdfSnapshot) {
    const canCompleteLegacyPair =
      allowLegacySnapshotBackfill &&
      doc.documentSnapshot.source === "legacy_backfill" &&
      lifecycle !== "draft";
    if (!canCompleteLegacyPair) {
      return normalizeDocumentIntegrityState(
        {
          ...doc,
          documentLifecycle: lifecycle,
          integrityLock,
          snapshotIntegrityRequired: true,
        },
        {
          requireDocumentSnapshot: true,
          requirePdfSnapshot: true,
          requireSnapshotSeal: !allowLegacySealMigration,
        },
      );
    }

    const pdfSnapshot = buildDocumentPdfSnapshot(
      doc.documentSnapshot,
      profile,
      doc.issuedAt ?? doc.updatedAt,
    );
    return normalizeDocumentIntegrityState({
      ...doc,
      documentLifecycle: lifecycle,
      integrityLock,
      pdfSnapshot,
      snapshotIntegrityRequired: true,
      snapshotSeal: buildDocumentSnapshotSeal(
        doc.id,
        doc.documentSnapshot,
        pdfSnapshot,
      ),
    });
  }

  if (doc.documentSnapshot && doc.pdfSnapshot) {
    if (!doc.snapshotSeal && !allowLegacySealMigration) {
      return normalizeDocumentIntegrityState(
        {
          ...doc,
          documentLifecycle: lifecycle,
          integrityLock,
          snapshotIntegrityRequired: true,
        },
        { requireSnapshotSeal: true },
      );
    }
    return normalizeDocumentIntegrityState({
      ...doc,
      documentLifecycle: lifecycle,
      integrityLock,
      snapshotIntegrityRequired: true,
      snapshotSeal:
        doc.snapshotSeal ??
        buildDocumentSnapshotSeal(
          doc.id,
          doc.documentSnapshot,
          doc.pdfSnapshot,
        ),
    });
  }

  if (!shouldBackfillHistoricalSnapshot(doc)) {
    return normalizeDocumentIntegrityState({
      ...doc,
      documentLifecycle: doc.documentLifecycle ?? lifecycle,
      integrityLock: doc.integrityLock ?? integrityLock,
    });
  }

  if (!allowLegacySnapshotBackfill) {
    return normalizeDocumentIntegrityState(
      {
        ...doc,
        documentLifecycle: lifecycle,
        integrityLock,
        snapshotIntegrityRequired: true,
      },
      {
        requireDocumentSnapshot: true,
        requirePdfSnapshot: true,
        requireSnapshotSeal: true,
      },
    );
  }

  const documentSnapshot = deriveLegacySnapshotForReadOnly(doc, profile);
  const pdfSnapshot = buildDocumentPdfSnapshot(
    documentSnapshot,
    profile,
    doc.issuedAt ?? doc.updatedAt,
  );
  return normalizeDocumentIntegrityState({
    ...doc,
    documentLifecycle: "issued",
    integrityLock: "locked",
    documentSnapshot,
    pdfSnapshot,
    snapshotIntegrityRequired: true,
    snapshotSeal: buildDocumentSnapshotSeal(
      doc.id,
      documentSnapshot,
      pdfSnapshot,
    ),
  });
}

export function touchAppData(data: AppData): AppData {
  const guarded = enforceAppliedTestDocumentRetirements(data);
  return {
    ...guarded,
    meta: {
      ...guarded.meta,
      lastModified: new Date().toISOString(),
    },
  };
}

export function getDataTimestamp(data: AppData): string {
  return data.meta?.lastModified ?? "1970-01-01T00:00:00.000Z";
}

function normalizedDemoWorkspaceData(): AppData {
  const demo = createDemoWorkspaceData();
  return normalizeLoadedData(demo, {
    legacyBackfillDocumentIds: new Set(
      demo.documents.map((document) => document.id),
    ),
  });
}

export function loadData(storageKeyOverride?: string): AppData {
  if (typeof window === "undefined") return EMPTY_DATA;
  let storage: Storage;
  let storageKey: string;
  let raw: string | null;
  try {
    storage = localStorage;
    storageKey = currentStorageKey(storageKeyOverride);
    raw = storage.getItem(storageKey);
  } catch {
    return isDemoWorkspaceMode() ? normalizedDemoWorkspaceData() : EMPTY_DATA;
  }
  const cached = matchingPersistedSnapshotCache(storage, storageKey, raw);
  const cachedNormalized = cachedNormalizedSnapshot(cached);
  if (cachedNormalized) return cachedNormalized;
  if (!raw) {
    const fallback = isDemoWorkspaceMode()
      ? normalizedDemoWorkspaceData()
      : EMPTY_DATA;
    rememberPersistedSnapshot(storage, storageKey, null, {
      normalized: fallback,
      equivalentData: fallback,
    });
    return fallback;
  }

  const parsedResult = readCachedParsedStoredData(storage, storageKey, raw);
  if (!parsedResult.ok) {
    // A missing external base is never an empty workspace and must never be
    // quarantined/rewritten. The asynchronous loader hydrates it first.
    if (raw.startsWith(INDEXED_APP_DATA_PREFIX)) throw new Error("indexed_snapshot_not_loaded");
    const quarantined: AppData = {
      ...EMPTY_DATA,
      workspaceIntegrityQuarantine: [
        {
          collection: "workspace",
          reason: "malformed_collection",
          rawValue: raw,
        },
      ],
    };
    saveData(quarantined, { storageKey: storageKeyOverride });
    return quarantined;
  }
  const parsed = parsedResult.value;

  try {
    const normalized = normalizeLoadedData(parsed);
    rememberPersistedSnapshot(storage, storageKey, raw, {
      normalized,
      equivalentData: cached?.equivalentData ?? normalized,
    });
    if (JSON.stringify(parsed) !== JSON.stringify(normalized)) {
      saveData(normalized, { storageKey: storageKeyOverride });
    }
    return normalized;
  } catch {
    const quarantined: AppData = {
      ...EMPTY_DATA,
      workspaceIntegrityQuarantine: [
        {
          collection: "workspace",
          reason: "malformed_collection",
          rawValue: raw,
        },
      ],
    };
    saveData(quarantined, { storageKey: storageKeyOverride });
    return quarantined;
  }
}

export async function loadDataPreferPersistentCache(
  options: {
    storageKey?: string;
    readCache?: typeof readPersistedAppDataCache;
    onCacheMissLoaded?: (storageKey: string, raw: string | null) => void;
  } = {},
): Promise<AppData> {
  if (typeof window === "undefined") return EMPTY_DATA;

  let storage: Storage;
  let storageKey: string;
  let raw: string | null;
  try {
    storage = localStorage;
    storageKey = currentStorageKey(options.storageKey);
    raw = storage.getItem(storageKey);
  } catch {
    return loadData(options.storageKey);
  }

  if (raw?.startsWith(INDEXED_APP_DATA_PREFIX)) {
    await hydrateIndexedAppData(raw, storageKey);
    // Another tab may have published a different base while IDB was loading.
    if (storage.getItem(storageKey) !== raw) return loadDataPreferPersistentCache(options);
  }

  const memoryCache = matchingPersistedSnapshotCache(
    storage,
    storageKey,
    raw,
  );
  const memorySnapshot = cachedNormalizedSnapshot(memoryCache);
  if (memorySnapshot) return memorySnapshot;

  if (raw !== null) {
    const persistentSnapshot = await (
      options.readCache ?? readPersistedAppDataCache
    )(
      storageKey,
      raw,
    );
    if (persistentSnapshot) {
      try {
        if (storage.getItem(storageKey) === raw) {
          rememberPersistedSnapshot(storage, storageKey, raw, {
            normalized: persistentSnapshot,
            equivalentData: persistentSnapshot,
          });
          return persistentSnapshot;
        }
      } catch {
        return loadData(options.storageKey);
      }
    }
  }

  const loaded = loadData(options.storageKey);
  try {
    const currentKey = currentStorageKey(options.storageKey);
    const currentRaw = localStorage.getItem(currentKey);
    options.onCacheMissLoaded?.(currentKey, currentRaw);
  } catch {
    // La copia normalizada es opcional; el estado durable ya se ha cargado.
  }
  return loaded;
}

/**
 * Variante sin escrituras durables para controles previos al montaje del
 * workspace. Usa la copia normalizada solo si coincide con clave y raw exactos.
 */
export async function readPersistedDataSnapshotPreferPersistentCache(
  options: {
    storageKey?: string;
    readCache?: typeof readPersistedAppDataCache;
    onCacheMissLoaded?: (storageKey: string, raw: string | null) => void;
  } = {},
): Promise<AppData | null> {
  if (typeof window === "undefined") return null;

  let storage: Storage;
  let storageKey: string;
  let raw: string | null;
  try {
    storage = localStorage;
    storageKey = currentStorageKey(options.storageKey);
    raw = storage.getItem(storageKey);
  } catch {
    return readPersistedDataSnapshot(options.storageKey);
  }

  if (raw?.startsWith(INDEXED_APP_DATA_PREFIX)) {
    await hydrateIndexedAppData(raw, storageKey);
    if (storage.getItem(storageKey) !== raw) return readPersistedDataSnapshotPreferPersistentCache(options);
  }

  const memoryCache = matchingPersistedSnapshotCache(
    storage,
    storageKey,
    raw,
  );
  const memorySnapshot = cachedNormalizedSnapshot(memoryCache);
  if (memorySnapshot) return memorySnapshot;

  if (raw !== null) {
    const persistentSnapshot = await (
      options.readCache ?? readPersistedAppDataCache
    )(storageKey, raw);
    if (persistentSnapshot) {
      try {
        if (storage.getItem(storageKey) === raw) {
          rememberPersistedSnapshot(storage, storageKey, raw, {
            normalized: persistentSnapshot,
            equivalentData: persistentSnapshot,
          });
          return persistentSnapshot;
        }
      } catch {
        return readPersistedDataSnapshot(options.storageKey);
      }
    }
  }

  const loaded = readPersistedDataSnapshot(options.storageKey);
  if (!loaded) return null;
  try {
    const currentKey = currentStorageKey(options.storageKey);
    const currentRaw = localStorage.getItem(currentKey);
    options.onCacheMissLoaded?.(currentKey, currentRaw);
  } catch {
    // La copia normalizada es opcional; el estado durable no se modifica.
  }
  return loaded;
}

/**
 * Lee el estado durable actual sin escribir normalizaciones en localStorage.
 * Permite recuperar una precondición obsoleta cuando el dominio de negocio
 * sigue intacto y solo cambiaron metadatos de sincronización.
 */
export function readPersistedDataSnapshot(
  storageKeyOverride?: string,
): AppData | null {
  if (typeof window === "undefined") return null;
  try {
    const storage = localStorage;
    const storageKey = currentStorageKey(storageKeyOverride);
    const raw = storage.getItem(storageKey);
    const cached = matchingPersistedSnapshotCache(storage, storageKey, raw);
    const cachedNormalized = cachedNormalizedSnapshot(cached);
    if (cachedNormalized) return cachedNormalized;
    if (!raw) {
      const fallback = isDemoWorkspaceMode()
        ? normalizedDemoWorkspaceData()
        : EMPTY_DATA;
      rememberPersistedSnapshot(storage, storageKey, null, {
        normalized: fallback,
        equivalentData: fallback,
      });
      return fallback;
    }
    const parsedResult = readCachedParsedStoredData(storage, storageKey, raw);
    if (!parsedResult.ok) return null;
    const normalized = normalizeLoadedData(parsedResult.value);
    rememberPersistedSnapshot(storage, storageKey, raw, {
      normalized,
      equivalentData: cached?.equivalentData ?? normalized,
    });
    return normalized;
  } catch {
    return null;
  }
}

function profileDiffersFromDefault(
  profile: Partial<BusinessProfile> | undefined,
): boolean {
  if (!profile) return false;
  const current = profile as Record<string, unknown>;
  const defaults = DEFAULT_PROFILE as unknown as Record<string, unknown>;
  return Object.keys(current).some(
    (key) => JSON.stringify(current[key]) !== JSON.stringify(defaults[key]),
  );
}

export function fiscalNotificationsWorkspaceHasStoredContent(
  value: unknown,
): boolean {
  if (value === undefined || value === null) return false;
  if (isEmptyFiscalWorkspacePlaceholder(value)) return false;
  const envelope = parseFiscalNotificationsWorkspaceStorageEnvelopeV2(value);
  if (envelope) return envelope.workspace.documents.length > 0;
  const workspace = parseFiscalNotificationsWorkspaceForPersistenceV1(value);
  if (workspace) return workspace.documents.length > 0;
  return true;
}

function isEmptyFiscalWorkspacePlaceholder(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) return true;
  if (!Array.isArray(record.documents) || record.documents.length > 0) {
    return false;
  }
  return [
    "packages",
    "files",
    "parts",
    "authorities",
    "references",
    "evidence",
    "debts",
    "debtObservations",
    "cases",
    "relations",
    "analysisSnapshots",
    "paymentOptions",
    "paymentPlans",
    "installments",
    "interestCalculations",
    "deadlineRules",
    "obligations",
    "timeline",
    "accountingDrafts",
    "auditEvents",
    "driveArchives",
  ].every((key) => {
    const entry = record[key];
    return entry === undefined || (Array.isArray(entry) && entry.length === 0);
  });
}

function pendingChangesHaveContent(
  pendingChanges: NonNullable<AppData["meta"]>["pendingChanges"],
): boolean {
  if (!Array.isArray(pendingChanges)) return false;
  return pendingChanges.some((change) => {
    if (change.entityType !== "fiscal_notifications_workspace") return true;
    if (change.deleted) return false;
    return fiscalNotificationsWorkspaceHasStoredContent(change.payload);
  });
}

function storedDataHasContent(parsed: Partial<AppData>): boolean {
  return (
    (parsed.documents?.length ?? 0) > 0 ||
    (parsed.customers?.length ?? 0) > 0 ||
    (parsed.expenses?.length ?? 0) > 0 ||
    (parsed.recurringExpenses?.length ?? 0) > 0 ||
    (parsed.userReminders?.length ?? 0) > 0 ||
    (parsed.suppliers?.length ?? 0) > 0 ||
    (parsed.products?.length ?? 0) > 0 ||
    (parsed.testDocumentRetirementBatches?.length ?? 0) > 0 ||
    fiscalNotificationsWorkspaceHasStoredContent(
      parsed.fiscalNotificationsWorkspace,
    ) ||
    (parsed.workspaceIntegrityQuarantine?.length ?? 0) > 0 ||
    pendingChangesHaveContent(parsed.meta?.pendingChanges) ||
    Object.values(parsed.counters ?? {}).some((value) => (value ?? 0) > 0) ||
    Boolean(parsed.verifactuChain) ||
    profileDiffersFromDefault(parsed.profile)
  );
}

function inMemoryDataIsEmpty(data: AppData): boolean {
  return !storedDataHasContent(data);
}

export type SaveDataBlockedReason =
  | "cloud_snapshot_incomplete"
  | "quota_exceeded"
  | "storage_unavailable"
  | "serialization_failed"
  | "fiscal_workspace_projection_failed"
  | "fiscal_pending_change_projection_failed"
  | "fiscal_projection_failed"
  | "fiscal_serialization_failed"
  | "protected_existing_data"
  | "stale_precondition"
  | "write_failed"
  | "verification_failed";

export type SaveDataResult =
  | { status: "applied" }
  | { status: "blocked"; reason: SaveDataBlockedReason }
  | { status: "indeterminate"; reason: "storage_state_unknown" };

export interface SaveDataOptions {
  expected?: AppData;
  /** Clave durable resuelta por el limite de espacio de trabajo. */
  storageKey?: string;
  /**
   * Los comandos fiscales ya parten de un snapshot durable verificado y su
   * envelope puede necesitar esa base para conservar la genealogia. Evita la
   * proyeccion y compresion redundante sin base antes de leer localStorage.
   */
  fiscalNotificationsBaseAwareProjection?: boolean;
}

function fiscalProjectionFailureReason(
  error: unknown,
): SaveDataBlockedReason {
  try {
    if (
      error instanceof Error &&
      error.message === "fiscal_workspace_privacy_projection_failed"
    ) {
      return "fiscal_workspace_projection_failed";
    }
    if (
      error instanceof Error &&
      error.message === "fiscal_pending_change_privacy_projection_failed"
    ) {
      return "fiscal_pending_change_projection_failed";
    }
  } catch {
    return "fiscal_projection_failed";
  }
  return "fiscal_projection_failed";
}

/**
 * Comprueba sin escribir si el estado durable actual coincide exactamente con
 * el estado en memoria. Se usa únicamente para recuperar una referencia de
 * almacenamiento obsoleta tras un fallo anterior; una divergencia real sigue
 * siendo fail-closed.
 */
export function inspectPersistedData(
  expected: AppData,
  options: Pick<SaveDataOptions, "storageKey"> = {},
): SaveDataResult {
  if (typeof window === "undefined") {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  try {
    const storage = localStorage;
    const storageKey = currentStorageKey(options.storageKey);
    const raw = storage.getItem(storageKey);
    return storedRawMatchesExpected(raw, expected, storageKey, storage)
      ? { status: "applied" }
      : { status: "blocked", reason: "stale_precondition" };
  } catch {
    return { status: "blocked", reason: "storage_unavailable" };
  }
}

function storageWriteFailureReason(error: unknown): SaveDataBlockedReason {
  try {
    const source = error as { name?: unknown; code?: unknown } | null;
    const name = source ? String(source.name ?? "") : "";
    const code = source ? Number(source.code) : Number.NaN;
    if (isBrowserStorageQuotaError(error)) {
      return "quota_exceeded";
    }
    if (name === "SecurityError" || code === 18) {
      return "storage_unavailable";
    }
  } catch {
    return "write_failed";
  }
  return "write_failed";
}

function restoreStoredRaw(
  storage: Storage,
  storageKey: string,
  beforeRaw: string | null,
  attemptedRaw: string,
): boolean {
  let currentRaw: string | null;
  try {
    currentRaw = storage.getItem(storageKey);
  } catch {
    return false;
  }

  if (currentRaw === beforeRaw) return true;
  if (currentRaw !== attemptedRaw) return false;

  try {
    if (beforeRaw === null) {
      storage.removeItem(storageKey);
    } else {
      storage.setItem(storageKey, beforeRaw);
    }
  } catch {
    return false;
  }

  try {
    return storage.getItem(storageKey) === beforeRaw;
  } catch {
    return false;
  }
}

function storedRawMatchesExpected(
  raw: string | null,
  expected: AppData,
  storageKey: string,
  storage: Storage,
): boolean {
  if (raw === null) {
    if (inMemoryDataIsEmpty(expected)) return true;
    if (storageKey !== DEMO_WORKSPACE_STORAGE_KEY) return false;
    return (
      stableStringifySnapshot(normalizedDemoWorkspaceData()) ===
      stableStringifySnapshot(expected)
    );
  }

  try {
    const cached = matchingPersistedSnapshotCache(storage, storageKey, raw);
    if (
      (cached?.equivalentData === expected &&
        cached.equivalentDataTimestamp === getDataTimestamp(expected)) ||
      (cachedNormalizedSnapshot(cached) === expected &&
        cached?.normalizedTimestamp === getDataTimestamp(expected))
    ) {
      return true;
    }
    const parsedResult = readCachedParsedStoredData(storage, storageKey, raw);
    if (!parsedResult.ok) return false;
    const parsed = parsedResult.value;
    // The exact persisted projection is also a valid CAS baseline. A derived
    // read model can raise counters/add integrity signals without a write.
    // Losing the equivalent-object cache must not turn our unchanged bytes
    // into a concurrent edit. Compare every persisted field, not timestamps.
    if (
      stableStringifySnapshot(parsed) ===
      stableStringifySnapshot(projectAppDataForPersistence(expected, parsed))
    ) {
      return true;
    }
    const normalizedCurrent =
      cachedNormalizedSnapshot(cached) ?? normalizeLoadedData(parsed);
    rememberPersistedSnapshot(storage, storageKey, raw, {
      normalized: normalizedCurrent,
      equivalentData: cached?.equivalentData,
    });
    return (
      stableStringifySnapshot(
        projectAppDataForPersistence(normalizedCurrent, parsed),
      ) ===
      stableStringifySnapshot(projectAppDataForPersistence(expected, parsed))
    );
  } catch {
    return false;
  }
}

export function saveData(
  data: AppData,
  options: SaveDataOptions = {},
): SaveDataResult {
  if (typeof window === "undefined") {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  let projectedWithoutBase: unknown;
  if (!options.fiscalNotificationsBaseAwareProjection) {
    try {
      projectedWithoutBase = projectAppDataForPersistence(data);
    } catch {
      return { status: "blocked", reason: "serialization_failed" };
    }
  }

  let storage: Storage;
  let storageKey: string;
  let beforeRaw: string | null;
  try {
    storage = localStorage;
    storageKey = currentStorageKey(options.storageKey);
    beforeRaw = storage.getItem(storageKey);
  } catch {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  if (
    options.expected &&
    !storedRawMatchesExpected(
      beforeRaw,
      options.expected,
      storageKey,
      storage,
    )
  ) {
    return { status: "blocked", reason: "stale_precondition" };
  }

  let projected: unknown;
  let serialized: string;
  const serialize = (value: unknown) => beforeRaw?.startsWith(INDEXED_APP_DATA_PREFIX)
    ? serializeIndexedAppData(beforeRaw, storageKey, value)
    : serializeStoredData(value);
  if (
    !options.fiscalNotificationsBaseAwareProjection &&
    !needsBaseAwareFiscalProjection(data)
  ) {
    projected = projectedWithoutBase;
    try { serialized = serialize(projected); } catch {
      return { status: "blocked", reason: "serialization_failed" };
    }
  } else {
    let baseValue: unknown;
    if (beforeRaw !== null) {
      const parsedResult = readCachedParsedStoredData(
        storage,
        storageKey,
        beforeRaw,
      );
      if (parsedResult.ok) baseValue = parsedResult.value;
    }
    try {
      projected = projectAppDataForPersistence(data, baseValue);
    } catch (error) {
      return {
        status: "blocked",
        reason: options.fiscalNotificationsBaseAwareProjection
          ? fiscalProjectionFailureReason(error)
          : "serialization_failed",
      };
    }
    try {
      serialized = serialize(projected);
    } catch {
      return {
        status: "blocked",
        reason: options.fiscalNotificationsBaseAwareProjection
          ? "fiscal_serialization_failed"
          : "serialization_failed",
      };
    }
  }

  if (beforeRaw && inMemoryDataIsEmpty(data)) {
    const parsedResult = readCachedParsedStoredData(
      storage,
      storageKey,
      beforeRaw,
    );
    if (!parsedResult.ok) {
      return { status: "blocked", reason: "protected_existing_data" };
    }
    if (storedDataHasContent(parsedResult.value as Partial<AppData>)) {
      return { status: "blocked", reason: "protected_existing_data" };
    }
  }

  // Once a workspace needs the compact representation, keep it compact on
  // subsequent writes instead of retrying an unnecessarily larger Base64.
  if (beforeRaw?.startsWith(PACKED_GZIP_STORAGE_PREFIX)) {
    try {
      serialized = compactSerializedStoredData(serialized);
    } catch {
      return { status: "blocked", reason: "serialization_failed" };
    }
  }

  if (beforeRaw === serialized) {
    rememberPersistedSnapshot(storage, storageKey, serialized, {
      parsed: projected,
      equivalentData: data,
    });
    return { status: "applied" };
  }

  // La serialización y la protección anti-vaciado pueden ser costosas. Una
  // segunda lectura inmediatamente antes del write evita pisar un cambio de
  // otra pestaña que ya sea observable. localStorage no ofrece CAS síncrono;
  // cualquier cambio detectado se conserva y se declara indeterminado.
  try {
    if (storage.getItem(storageKey) !== beforeRaw) {
      return { status: "indeterminate", reason: "storage_state_unknown" };
    }
  } catch {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  let writeError: unknown;
  try {
    storage.setItem(storageKey, serialized);
  } catch (error) {
    writeError = error;
  }

  if (
    writeError !== undefined &&
    storageWriteFailureReason(writeError) === "quota_exceeded" &&
    !serialized.startsWith(PACKED_GZIP_STORAGE_PREFIX) &&
    !serialized.startsWith(INDEXED_APP_DATA_PREFIX)
  ) {
    try {
      const compact = compactSerializedStoredData(serialized);
      if (compact.length < serialized.length) {
        // The failed write must have left the original untouched. Neither a
        // concurrent writer nor an ambiguous failure permits this retry.
        if (storage.getItem(storageKey) === beforeRaw) {
          serialized = compact;
          writeError = undefined;
          try {
            storage.setItem(storageKey, serialized);
          } catch (error) {
            writeError = error;
          }
        }
      }
    } catch {
      // Keep the original quota failure; no data has been removed to make room.
    }
  }

  let writtenRaw: string | null | undefined;
  try {
    writtenRaw = storage.getItem(storageKey);
  } catch {
    writtenRaw = undefined;
  }

  if (writeError === undefined && writtenRaw === serialized) {
    rememberPersistedSnapshot(storage, storageKey, serialized, {
      parsed: projected,
      equivalentData: data,
    });
    return { status: "applied" };
  }

  if (writtenRaw === beforeRaw) {
    return {
      status: "blocked",
      reason:
        writeError === undefined
          ? "verification_failed"
          : storageWriteFailureReason(writeError),
    };
  }

  // Un tercer raw no se puede atribuir con seguridad a esta escritura: puede
  // proceder de otra pestaña. Sobrescribirlo con un rollback ciego perdería
  // datos, así que se conserva y el estado se declara indeterminado.
  if (writtenRaw !== undefined && writtenRaw !== serialized) {
    return { status: "indeterminate", reason: "storage_state_unknown" };
  }

  if (!restoreStoredRaw(storage, storageKey, beforeRaw, serialized)) {
    return { status: "indeterminate", reason: "storage_state_unknown" };
  }

  if (writeError !== undefined) {
    return { status: "blocked", reason: storageWriteFailureReason(writeError) };
  }
  return { status: "blocked", reason: "verification_failed" };
}

function publishVerifiedIndexedPointer(
  storage: Storage,
  storageKey: string,
  beforeRaw: string | null,
  raw: string,
  isCurrent?: () => boolean,
): SaveDataResult {
  if (isCurrent?.() === false || storage.getItem(storageKey) !== beforeRaw) {
    return { status: "blocked", reason: "stale_precondition" };
  }
  let writeError: unknown;
  try { storage.setItem(storageKey, raw); } catch (error) { writeError = error; }
  const readback = storage.getItem(storageKey);
  if (writeError === undefined && readback === raw) return { status: "applied" };
  if (readback === beforeRaw) return { status: "blocked", reason: "quota_exceeded" };
  if (readback !== raw || !restoreStoredRaw(storage, storageKey, beforeRaw, raw)) {
    return { status: "indeterminate", reason: "storage_state_unknown" };
  }
  return { status: "blocked", reason: "verification_failed" };
}

/** Free space for the event checkpoint after its quota failure. Relocate the
 * exact persisted projection, including any drafts or pending local changes. */
export async function makeRoomForCentralCheckpoint(
  storageKey: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  try {
    if (!isCurrent()) return false;
    const storage = localStorage;
    const before = storage.getItem(storageKey);
    if (!before) return false;
    if (before.startsWith(INDEXED_APP_DATA_PREFIX)) {
      await hydrateIndexedAppData(before, storageKey);
    }
    if (!isCurrent() || storage.getItem(storageKey) !== before) return false;
    const parsed = parseStoredData(before, storageKey);
    if (!isRecord(parsed)) return false;
    const raw = await prepareIndexedAppData(storageKey, parsed);
    if (raw.length >= before.length) return false;
    const result = publishVerifiedIndexedPointer(storage, storageKey, before, raw, isCurrent);
    if (result.status !== "applied") return false;
    const cached = matchingPersistedSnapshotCache(storage, storageKey, before);
    persistedSnapshotCache = { ...cached, storage, storageKey, raw, parsed };
    return true;
  } catch {
    return false;
  }
}

/** Move a quota-blocked full snapshot to verified IndexedDB, not another
 * compressed localStorage copy. No cursor/state is published before readback.
 * The original remains intact until the small pointer is safely committed.
 */
export async function saveDataAsync(
  data: AppData,
  options: SaveDataOptions & { isCurrent?: () => boolean } = {},
): Promise<SaveDataResult> {
  const first = saveData(data, options);
  if (first.status !== "blocked" || first.reason !== "quota_exceeded") return first;
  let storage: Storage;
  const storageKey = currentStorageKey(options.storageKey);
  let beforeRaw: string | null;
  try {
    storage = localStorage;
    beforeRaw = storage.getItem(storageKey);
  } catch {
    return { status: "blocked", reason: "storage_unavailable" };
  }
  if (options.isCurrent?.() === false) return { status: "blocked", reason: "stale_precondition" };
  try {
    if (options.expected && !storedRawMatchesExpected(beforeRaw, options.expected, storageKey, storage)) {
      return { status: "blocked", reason: "stale_precondition" };
    }
    const base = beforeRaw === null ? undefined : parseStoredData(beforeRaw, storageKey);
    const projected = projectAppDataForPersistence(data, base);
    const raw = await prepareIndexedAppData(storageKey, projected);
    const result = publishVerifiedIndexedPointer(storage, storageKey, beforeRaw, raw, options.isCurrent);
    if (result.status === "applied") {
      rememberPersistedSnapshot(storage, storageKey, raw, { parsed: projected, equivalentData: data });
    }
    return result;
  } catch {
    // Never delete the original or pretend a failed IDB write is durable.
    try {
      if (storage.getItem(storageKey) === beforeRaw) return first;
    } catch {
      // A failed read cannot establish which snapshot is durable.
    }
    return { status: "indeterminate", reason: "storage_state_unknown" };
  }
}

export function clearPersistedAppData(
  expected: AppData,
  options: Pick<SaveDataOptions, "storageKey"> = {},
): SaveDataResult {
  if (typeof window === "undefined") {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  let storage: Storage;
  let storageKey: string;
  let beforeRaw: string | null;
  try {
    storage = localStorage;
    storageKey = currentStorageKey(options.storageKey);
    beforeRaw = storage.getItem(storageKey);
  } catch {
    return { status: "blocked", reason: "storage_unavailable" };
  }

  if (!storedRawMatchesExpected(beforeRaw, expected, storageKey, storage)) {
    return { status: "blocked", reason: "stale_precondition" };
  }

  try {
    storage.removeItem(storageKey);
  } catch {
    return { status: "blocked", reason: "write_failed" };
  }

  try {
    if (storage.getItem(storageKey) !== null) {
      return { status: "blocked", reason: "verification_failed" };
    }
    persistedSnapshotCache = null;
    void deletePersistedAppDataCache(storageKey);
    void deletePersistedAppEntityShadow(storageKey);
    return { status: "applied" };
  } catch {
    return { status: "indeterminate", reason: "storage_state_unknown" };
  }
}

/** @deprecated Usar assignNextDocumentNumber desde documents.ts */
export function nextDocumentNumber(
  type: DocumentType,
  counters: AppData["counters"],
  year = new Date().getFullYear(),
): { number: string; counters: AppData["counters"] } {
  const next = counters[type] + 1;
  const prefix = type === "factura" ? "F" : type === "presupuesto" ? "P" : "R";
  return {
    number: `${prefix}-${year}-${String(next).padStart(4, "0")}`,
    counters: { ...counters, [type]: next },
  };
}
