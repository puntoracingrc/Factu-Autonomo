import { canUseCloudForUser } from "../billing/cloud-access";
import { registerCurrentCloudDevice } from "../cloud/device-client";
import { mergeRemoteOntoLocal } from "../cloud/incremental";
import { loadCentralBusinessDurableQueue, withCentralBusinessQueueLock } from "../central-business-authority/durable-queue";
import { adoptCentralBusinessEventsFromServerIntoAppData } from "../central-business-authority/events-app-data-sync";
import { syncCentralInvoiceAuthorityEventsIntoAppData } from "../central-invoice-authority/events-app-data-sync";
import { pullFiscalNotificationsWorkspaceChanges } from "../fiscal-notifications/workspace-cloud-repository";
import { hydrateIndexedAppData, INDEXED_APP_DATA_PREFIX, prepareIndexedAppData } from "../indexed-app-data-storage";
import { projectAppDataForPersistence } from "../storage";
import { EMPTY_DATA, type AppData } from "../types";
import { isActiveWorkspaceOwnerScope } from "../workspace-owner-runtime";
import { hasWorkspaceContent } from "../workspace-state";
import { initializeWorkspaceStorage, readWorkspaceStorageBinding, type WorkspaceStorageScope, workspaceStorageKeyForUser } from "../workspace-storage";
import { pullHistoricalWorkspaceArchiveFromBrowser } from "./archive-client";
import { mergeHistoricalWorkspaceArchive } from "./archive";
import { archiveWorkspaceRecoveryRaw } from "./local-recovery-vault";

type UserScope = Extract<WorkspaceStorageScope, { kind: "user" }>;

/** Rebuild out of view. Receiving a page here must not change the live cursor
 * or start any of the application's outgoing synchronization flows. */
async function readConfirmedWorkspace(ownerScope: string, billingOwner: string, check: () => void) {
  const access = await canUseCloudForUser(billingOwner);
  check();
  if (!access.allowed) throw new Error("Esta empresa necesita acceso a su copia central para recuperarla.");
  const device = await registerCurrentCloudDevice({ expectedOwnerScope: ownerScope, notifyReactivated: false });
  check();
  if (device.error || device.allowed === false) throw new Error(device.message ?? device.error ?? "El servidor no pudo verificar este dispositivo.");

  const archive = await pullHistoricalWorkspaceArchiveFromBrowser({ expectedOwnerScope: ownerScope });
  check();
  if (!archive.ok) throw new Error(archive.message);
  let data: AppData = archive.value ? mergeHistoricalWorkspaceArchive(EMPTY_DATA, archive.value).data : EMPTY_DATA;
  const pages = new Map<string, string>();
  const business = await adoptCentralBusinessEventsFromServerIntoAppData({ ownerScope, limit: 500 }, {
    storage: { getItem: key => pages.get(key) ?? null, setItem: (key, value) => { pages.set(key, value); } },
    getCurrentData: () => data,
    commit: (expected, build) => {
      check();
      const next = build(expected);
      data = next.data;
      return { status: "applied", data, value: next.value, replayed: false };
    },
  });
  check();
  if (!business.ok) throw new Error(business.message);

  const invoiceLimit = 50;
  for (let page = 0; page < 100; page++) {
    const received = await syncCentralInvoiceAuthorityEventsIntoAppData({ data, expectedOwnerScope: ownerScope, limit: invoiceLimit });
    check();
    const invoices = received.value.localSync;
    if (!invoices.ok) throw new Error(invoices.message ?? "No se pudieron verificar las facturas del servidor.");
    data = received.data;
    if (invoices.pulledEvents < invoiceLimit) break;
    if (page === 99) throw new Error("La descarga de las facturas centrales está incompleta.");
  }
  const fiscal = await pullFiscalNotificationsWorkspaceChanges(ownerScope);
  check();
  if (!business.pulled && !archive.value && !data.documents.length && !fiscal.length) {
    throw new Error("El servidor todavía no ha confirmado datos de esta empresa.");
  }
  return { data: mergeRemoteOntoLocal(data, fiscal).data, sequence: business.nextSequence };
}

export async function recoverIndexedWorkspaceFromServer(input: {
  scope: UserScope;
  billingOwner: string;
  previousRaw: string;
  isCurrent: () => boolean;
}, readServer = readConfirmedWorkspace): Promise<void> {
  const { scope, previousRaw } = input;
  const { ownerScope, storageKey } = scope;
  const storage = localStorage;
  const check = () => {
    if (!input.isCurrent() || !isActiveWorkspaceOwnerScope(ownerScope) ||
        storageKey !== workspaceStorageKeyForUser(ownerScope) || !readWorkspaceStorageBinding(ownerScope, storage) ||
        storage.getItem(storageKey) !== previousRaw) {
      throw new Error("La sesión o la copia de esta empresa ha cambiado. Vuelve a abrirla.");
    }
  };
  check();
  if (!previousRaw.startsWith(INDEXED_APP_DATA_PREFIX)) throw new Error("La copia ha cambiado. Vuelve a abrir la empresa.");
  try {
    await hydrateIndexedAppData(previousRaw, storageKey);
    return; // The original base is readable again; use it as it stands.
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "indexed_snapshot_missing_or_invalid") throw error;
  }
  check();
  const queue = loadCentralBusinessDurableQueue(ownerScope);
  if (queue.operations.length) throw new Error("Este navegador tiene cambios pendientes de enviar. Se conservan aquí para revisarlos.");
  const server = await readServer(ownerScope, input.billingOwner, check);
  check();
  if (!hasWorkspaceContent(server.data) || server.sequence < queue.lastAppliedEventSequence) {
    throw new Error("El servidor todavía no ha confirmado una copia completa de esta empresa.");
  }
  if (!(await archiveWorkspaceRecoveryRaw(ownerScope, storageKey, previousRaw))) {
    throw new Error("No se pudo conservar el fragmento local. Vuelve a intentarlo.");
  }
  check();
  const verified = await prepareIndexedAppData(storageKey, projectAppDataForPersistence(server.data));
  await withCentralBusinessQueueLock(ownerScope, async () => {
    check();
    const latest = loadCentralBusinessDurableQueue(ownerScope);
    if (latest.revision !== queue.revision || latest.operations.length) {
      throw new Error("Hay cambios nuevos en otra pestaña. Vuelve a abrir la empresa.");
    }
    // The usual adoption gate also verifies later events before showing the
    // company. Both the staged snapshot and the original fragment are durable.
    if (!initializeWorkspaceStorage({ scope, initialRaw: verified, storage, source: "server", requireServerAdoption: true })) {
      throw new Error("El navegador no pudo guardar la copia verificada del servidor.");
    }
  });
}
