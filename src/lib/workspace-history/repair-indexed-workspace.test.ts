import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueCentralBusinessOperation } from "../central-business-authority/durable-queue";
import { INDEXED_APP_DATA_PREFIX, parseIndexedAppData } from "../indexed-app-data-storage";
import { EMPTY_DATA } from "../types";
import { setActiveWorkspaceOwnerScope } from "../workspace-owner-runtime";
import { initializeWorkspaceStorage, workspaceRequiresServerAdoption, workspaceStorageScopeForUser } from "../workspace-storage";
import { WORKSPACE_LOCAL_RECOVERY_VAULT_DATABASE, WORKSPACE_LOCAL_RECOVERY_VAULT_STORE } from "./local-recovery-vault";
import { recoverIndexedWorkspaceFromServer } from "./repair-indexed-workspace";

const scope = workspaceStorageScopeForUser("empresa-prueba-A");
const other = workspaceStorageScopeForUser("empresa-prueba-B");
const raw = INDEXED_APP_DATA_PREFIX + JSON.stringify({
  id: "missing-original", storageKey: scope.storageKey,
  delta: { fields: { draft: { replace: "anotación local" } }, remove: [] },
});
const input = { scope, billingOwner: "propietario-prueba", previousRaw: raw, isCurrent: () => true };
const data = { ...EMPTY_DATA, profile: { ...EMPTY_DATA.profile, name: "Empresa confirmada" } };
const read = vi.fn(async () => ({ data, sequence: 10 }));

beforeEach(() => {
  const contents = new Map<string, string>();
  const storage = {
    getItem: (key: string) => contents.get(key) ?? null,
    setItem: (key: string, value: string) => { contents.set(key, value); },
    removeItem: (key: string) => { contents.delete(key); },
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("indexedDB", new IDBFactory());
  setActiveWorkspaceOwnerScope(scope.ownerScope);
  expect(initializeWorkspaceStorage({ scope, storage, source: "server", initialRaw: raw })).toBe(true);
  storage.setItem(other.storageKey, "otra copia");
  read.mockClear();
});

afterEach(() => {
  setActiveWorkspaceOwnerScope(null);
  vi.unstubAllGlobals();
});

describe("recuperación explícita desde el servidor con base local ausente", () => {
  it("verifica la copia del servidor y archiva los bytes del fragmento antes de abrirla", async () => {
    await recoverIndexedWorkspaceFromServer(input, read);
    const restored = localStorage.getItem(scope.storageKey)!;
    expect(parseIndexedAppData(restored, scope.storageKey)).toMatchObject({ profile: { name: data.profile.name } });
    expect(localStorage.getItem(other.storageKey)).toBe("otra copia");
    expect(workspaceRequiresServerAdoption(scope.ownerScope, localStorage)).toBe(true);
    const request = indexedDB.open(WORKSPACE_LOCAL_RECOVERY_VAULT_DATABASE);
    const archived = await new Promise<unknown[]>((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const rows = db.transaction(WORKSPACE_LOCAL_RECOVERY_VAULT_STORE).objectStore(WORKSPACE_LOCAL_RECOVERY_VAULT_STORE).getAll();
        rows.onsuccess = () => { db.close(); resolve(rows.result); };
        rows.onerror = () => { db.close(); reject(rows.error); };
      };
    });
    expect(archived).toEqual([expect.objectContaining({ ownerScope: scope.ownerScope, sourceStorageKey: scope.storageKey, raw })]);
  });

  it("un fallo de red, una respuesta vacía o un cambio de empresa conservan el fragmento original", async () => {
    await expect(recoverIndexedWorkspaceFromServer(input, async () => { throw new Error("sin red"); })).rejects.toThrow("sin red");
    await expect(recoverIndexedWorkspaceFromServer(input, async () => ({ data: EMPTY_DATA, sequence: 0 }))).rejects.toThrow();
    await expect(recoverIndexedWorkspaceFromServer(input, async () => {
      setActiveWorkspaceOwnerScope(other.ownerScope);
      return { data, sequence: 10 };
    })).rejects.toThrow();
    expect(localStorage.getItem(scope.storageKey)).toBe(raw);
    expect(workspaceRequiresServerAdoption(scope.ownerScope, localStorage)).toBe(false);
  });

  it("conserva una edición concurrente y bloquea la recuperación con operaciones pendientes", async () => {
    await expect(recoverIndexedWorkspaceFromServer(input, async () => {
      localStorage.setItem(scope.storageKey, "edición más reciente");
      return { data, sequence: 10 };
    })).rejects.toThrow();
    expect(localStorage.getItem(scope.storageKey)).toBe("edición más reciente");
    localStorage.setItem(scope.storageKey, raw);
    const id = "SYNTHETIC_CLIENT_OP_0123";
    enqueueCentralBusinessOperation({ ownerScope: scope.ownerScope, operationId: id,
      mutation: { idempotencyKey: id, operationKind: "upsert", entityType: "customer", entityId: "c1", expectedVersion: 0, payload: { id: "c1" } } });
    await expect(recoverIndexedWorkspaceFromServer(input, read)).rejects.toThrow("pendientes");
    expect(read).not.toHaveBeenCalled();
    expect(localStorage.getItem(scope.storageKey)).toBe(raw);
  });
});
