import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INDEXED_APP_DATA_PREFIX } from "../indexed-app-data-storage";
import { makeRoomForCentralCheckpoint, parseStoredData } from "../storage";
import { setActiveWorkspaceOwnerScope } from "../workspace-owner-runtime";
import { initializeWorkspaceStorage, workspaceStorageScopeForUser } from "../workspace-storage";
import {
  applyCentralBusinessEventPage,
  loadCentralBusinessDurableQueue,
  recordCentralBusinessEntityVersionCheckpoint,
} from "./durable-queue";
import type { CentralBusinessBrowserEvent } from "./events-client";

class SharedQuota {
  private values = new Map<string, string>();
  limit = Infinity;
  get used() {
    return [...this.values].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
  }
  getItem(key: string) { return this.values.get(key) ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) {
    const old = this.values.get(key);
    const required = this.used - (old === undefined ? 0 : key.length + old.length) + key.length + value.length;
    if (required > this.limit) throw new DOMException("Full", "QuotaExceededError");
    this.values.set(key, value);
  }
}

const owner = "synthetic-company-full";
const scope = workspaceStorageScopeForUser(owner);
const other = workspaceStorageScopeForUser("synthetic-other-owner").storageKey;
const pageRaw = JSON.stringify({ documents: [{ id: "synthetic-draft", notes: "abc".repeat(4000) }], futureField: 17 });
const event: CentralBusinessBrowserEvent = {
  schema: "CENTRAL_BUSINESS_EVENTS_RPC_ADAPTER_V1", eventId: "e1", eventSequence: 1,
  entityType: "customer", entityId: "c1", entityVersion: 1, operationKind: "upsert",
  contentHash: "a".repeat(64), payload: { id: "c1" }, actorDeviceId: "test-device",
  createdAt: "2026-01-01T00:00:00.000Z",
};
let storage: SharedQuota;

function receive() {
  return applyCentralBusinessEventPage({
    ownerScope: owner, workspaceStorageKey: scope.storageKey, events: [event], nextSequence: 1,
    applyEvent: async () => {},
    commitPage: async () => { storage.setItem(scope.storageKey, pageRaw); },
  });
}

beforeEach(() => {
  storage = new SharedQuota();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("indexedDB", new IDBFactory());
  setActiveWorkspaceOwnerScope(owner);
  expect(initializeWorkspaceStorage({ scope, storage, initialRaw: "{}", source: "server" })).toBe(true);
  storage.setItem(other, "otra empresa");
  storage.limit = storage.used + pageRaw.length;
});

afterEach(() => {
  setActiveWorkspaceOwnerScope(null);
  vi.unstubAllGlobals();
});

describe("checkpoint de una página central con el almacenamiento compartido lleno", () => {
  it("guarda los mismos datos, incluidas las claves desconocidas, antes de confirmar el cursor", async () => {
    expect(await receive()).toMatchObject({ ok: true, state: { lastAppliedEventSequence: 1 } });
    const raw = storage.getItem(scope.storageKey)!;
    expect(raw.startsWith(INDEXED_APP_DATA_PREFIX)).toBe(true);
    expect(parseStoredData(raw, scope.storageKey)).toEqual(JSON.parse(pageRaw));
    expect(loadCentralBusinessDurableQueue(owner).entityVersions["customer:c1"].contentHash).toBe(event.contentHash);
    expect(storage.getItem(other)).toBe("otra empresa");
  });

  it("conserva los datos y el cursor anterior si IndexedDB no puede confirmar la base", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(receive()).rejects.toMatchObject({ code: "STORAGE_WRITE_FAILED" });
    expect(storage.getItem(scope.storageKey)).toBe(pageRaw);
    expect(loadCentralBusinessDurableQueue(owner).lastAppliedEventSequence).toBe(0);
  });

  it("mantiene la versión confirmada por otra pestaña durante la recepción", async () => {
    const received = applyCentralBusinessEventPage({
      ownerScope: owner, workspaceStorageKey: scope.storageKey, events: [event], nextSequence: 1,
      applyEvent: async () => {},
      commitPage: async () => {
        recordCentralBusinessEntityVersionCheckpoint({
          ownerScope: owner,
          entities: [{ entityType: "customer", entityId: "other", version: 1, contentHash: "b".repeat(64) }],
        });
      },
    });
    await expect(received).rejects.toMatchObject({ code: "LOCAL_OPERATION_CONFLICT" });
    const queue = loadCentralBusinessDurableQueue(owner);
    expect(queue.lastAppliedEventSequence).toBe(0);
    expect(queue.entityVersions["customer:other"].contentHash).toBe("b".repeat(64));
  });

  it("no mueve la copia al cambiar de empresa ni publica sobre una edición concurrente", async () => {
    setActiveWorkspaceOwnerScope("synthetic-other-owner");
    await expect(receive()).rejects.toMatchObject({ code: "STORAGE_WRITE_FAILED" });
    expect(storage.getItem(scope.storageKey)).toBe(pageRaw);
    expect(loadCentralBusinessDurableQueue(owner).lastAppliedEventSequence).toBe(0);
    let checks = 0;
    const moved = await makeRoomForCentralCheckpoint(scope.storageKey, () => {
      if (++checks === 3) storage.setItem(scope.storageKey, '{"newer":true}');
      return true;
    });
    expect(moved).toBe(false);
    expect(storage.getItem(scope.storageKey)).toBe('{"newer":true}');
    expect(storage.getItem(other)).toBe("otra empresa");
  });
});
