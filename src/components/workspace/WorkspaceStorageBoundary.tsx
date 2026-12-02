"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Database,
  HardDrive,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

import { useCloudAuth } from "@/context/CloudAuthContext";
import { useCompany } from "@/context/CompanyContext";
import { WorkspaceStorageProvider } from "@/context/WorkspaceStorageContext";
import { useDemoWorkspaceMode } from "@/hooks/useDemoWorkspaceMode";
import { isUserEmailConfirmed } from "@/lib/auth/email-confirmation";
import { claimLegacyLocalCloudDeviceToken } from "@/lib/cloud/device-token";
import {
  LEGACY_APP_DATA_STORAGE_KEY,
  readPersistedDataSnapshotPreferPersistentCache,
  projectAppDataForPersistence,
  readPersistedDataSnapshot,
} from "@/lib/storage";
import { schedulePersistedAppDataCacheRefresh } from "@/lib/persisted-app-data-cache-refresh";
import { EMPTY_DATA, type AppData } from "@/lib/types";
import { hasWorkspaceContent } from "@/lib/workspace-state";
import { legacyWorkspaceMatchesVerifiedOwner } from "@/lib/workspace-legacy-ownership";
import {
  claimLegacyWorkspaceAuxiliarySessionStorage,
  claimLegacyWorkspaceAuxiliaryStorage,
} from "@/lib/workspace-auxiliary-storage";
import { setActiveWorkspaceOwnerScope } from "@/lib/workspace-owner-runtime";
import {
  adoptLegacyWorkspaceInPlace,
  claimWorkspaceStorageCandidate,
  initializeWorkspaceStorage,
  preserveWorkspaceStorageCandidate,
  readExistingGuestWorkspaceScope,
  resolveWorkspaceStorage,
  workspaceStorageKeyForUser,
  type WorkspaceStorageResolution,
  type WorkspaceStorageScope,
} from "@/lib/workspace-storage";

interface CandidateSummary {
  businessName: string;
  nif: string;
  documents: number;
  customers: number;
  suppliers: number;
  expenses: number;
}

interface IndexedWorkspaceRecovery {
  scope: Extract<WorkspaceStorageScope, { kind: "user" }>;
  raw: string;
}

type BoundaryState =
  | { status: "loading" }
  | { status: "recovering" }
  | { status: "blocked"; message: string; recovery?: IndexedWorkspaceRecovery }
  | {
      status: "review_required";
      resolution: Extract<
        WorkspaceStorageResolution,
        { status: "review_required" }
      >;
      summary: CandidateSummary | null;
    }
  | {
      status: "ready";
      scope: WorkspaceStorageScope;
    };

function candidateSummary(data: AppData | null): CandidateSummary | null {
  if (!data) return null;
  return {
    businessName:
      data.profile.commercialName?.trim() ||
      data.profile.name.trim() ||
      "Empresa sin nombre",
    nif: data.profile.nif.trim(),
    documents: data.documents.length,
    customers: data.customers.length,
    suppliers: data.suppliers.length,
    expenses: data.expenses.length,
  };
}

function emptyWorkspaceRaw(): string {
  return JSON.stringify(projectAppDataForPersistence(EMPTY_DATA));
}

function claimLegacyAuxiliaryData(ownerScope: string): void {
  claimLegacyWorkspaceAuxiliaryStorage(ownerScope, localStorage);
  claimLegacyWorkspaceAuxiliarySessionStorage(ownerScope, sessionStorage);
  claimLegacyLocalCloudDeviceToken(ownerScope);
}

export function WorkspaceStorageBoundary({
  children,
}: {
  children: (
    scope: WorkspaceStorageScope,
    recoveryOwnerScopes: readonly string[],
  ) => React.ReactNode;
}) {
  const { authReady, user, signOutAuthSession } = useCloudAuth();
  const userId = user?.id ?? null;
  const emailConfirmed = isUserEmailConfirmed(user);
  const {
    ready: companyReady,
    error: companyError,
    activeCompany,
    companies,
    refreshCompanies,
  } = useCompany();
  const recoveryOwnerScopes = useMemo(
    () => userId ? companies.map((company) => company.dataOwnerId) : [],
    [companies, userId],
  );
  const demoMode = useDemoWorkspaceMode();
  const [state, setState] = useState<BoundaryState>({ status: "loading" });
  const [confirmed, setConfirmed] = useState(false);
  const resolutionSequence = useRef(0);
  const ownerId = userId ? (activeCompany?.dataOwnerId ?? null) : null;
  const billingOwnerId = userId
    ? (activeCompany?.billingOwnerUserId ?? null)
    : null;
  const isLegacyAccountCompany = Boolean(
    userId && activeCompany && activeCompany.dataOwnerId === userId,
  );

  const resolve = useCallback(async () => {
    const sequence = resolutionSequence.current + 1;
    resolutionSequence.current = sequence;
    const setCurrentState = (next: BoundaryState) => {
      if (resolutionSequence.current !== sequence) return;
      setActiveWorkspaceOwnerScope(
        next.status === "ready" ? next.scope.ownerScope : null,
        next.status === "ready" ? billingOwnerId : null,
      );
      setState(next);
    };
    if (!authReady || !companyReady || typeof localStorage === "undefined") {
      setCurrentState({ status: "loading" });
      return;
    }
    if (userId && companyError) {
      setCurrentState({ status: "blocked", message: companyError });
      return;
    }
    if (userId && !ownerId) {
      setCurrentState({ status: "loading" });
      return;
    }
    setCurrentState({ status: "loading" });
    setConfirmed(false);
    try {
      const legacyData = await readPersistedDataSnapshotPreferPersistentCache({
        storageKey: LEGACY_APP_DATA_STORAGE_KEY,
        onCacheMissLoaded: schedulePersistedAppDataCacheRefresh,
      });
      const legacyHasContent = Boolean(
        isLegacyAccountCompany && legacyData && hasWorkspaceContent(legacyData),
      );
      const guestScope = readExistingGuestWorkspaceScope(localStorage);
      const guestData = guestScope
        ? await readPersistedDataSnapshotPreferPersistentCache({
            storageKey: guestScope.storageKey,
            onCacheMissLoaded: schedulePersistedAppDataCacheRefresh,
          })
        : null;
      const guestHasContent = Boolean(
        isLegacyAccountCompany && guestData && hasWorkspaceContent(guestData),
      );
      const canAutoClaimLegacy = Boolean(
        ownerId &&
        legacyData &&
        legacyHasContent &&
        (await legacyWorkspaceMatchesVerifiedOwner({
          data: legacyData,
          ownerScope: ownerId,
          storage: localStorage,
        })),
      );
      if (resolutionSequence.current !== sequence) return;
      const resolution = resolveWorkspaceStorage({
        userId: ownerId,
        demoMode: !ownerId && demoMode,
        legacyHasContent,
        guestHasContent,
        canAutoClaimLegacy,
        emptyRaw: emptyWorkspaceRaw(),
        storage: localStorage,
      });

      if (resolution.status === "blocked") {
        setCurrentState(resolution);
        return;
      }
      if (resolution.status === "review_required") {
        setCurrentState({
          status: "review_required",
          resolution,
          summary: candidateSummary(
            readPersistedDataSnapshot(resolution.candidateStorageKey),
          ),
        });
        return;
      }
      if (
        resolution.scope.kind === "user" &&
        (resolution.migration === "verified_legacy" ||
          resolution.migration === "verified_local")
      ) {
        claimLegacyAuxiliaryData(resolution.scope.ownerScope);
      }
      // Verify external workspace storage before mounting the store. A missing
      // or rejected IndexedDB base must show the existing safe error screen,
      // not leave AppStore startup waiting forever or expose an empty company.
      const { scope } = resolution;
      const raw = localStorage.getItem(scope.storageKey);
      try {
        await readPersistedDataSnapshotPreferPersistentCache({
          storageKey: resolution.scope.storageKey,
          onCacheMissLoaded: schedulePersistedAppDataCacheRefresh,
        });
      } catch (error) {
        if (
          emailConfirmed && scope.kind === "user" && raw &&
          scope.storageKey === workspaceStorageKeyForUser(scope.ownerScope) &&
          localStorage.getItem(scope.storageKey) === raw &&
          error instanceof Error && error.message === "indexed_snapshot_missing_or_invalid"
        ) {
          setCurrentState({
            status: "blocked",
            message: "Falta una parte de la copia de este navegador. Puedes descargar los datos confirmados de la empresa y conservar el fragmento local por separado.",
            recovery: { scope, raw },
          });
          return;
        }
        throw error;
      }
      if (resolutionSequence.current !== sequence) return;
      setCurrentState({ status: "ready", scope: resolution.scope });
    } catch (error) {
      setCurrentState({
        status: "blocked",
        message: error instanceof Error && error.message === "indexed_snapshot_missing_or_invalid"
          ? "No se ha podido verificar la copia de este perfil. Conserva los datos del navegador para poder revisar los cambios locales. Puedes abrir la empresa desde otro dispositivo."
          : "No se pudo preparar el espacio local de esta sesión con seguridad.",
      });
    }
  }, [
    authReady,
    billingOwnerId,
    companyError,
    companyReady,
    demoMode,
    emailConfirmed,
    isLegacyAccountCompany,
    ownerId,
    userId,
  ]);

  useEffect(() => {
    void resolve();
    return () => {
      resolutionSequence.current += 1;
    };
  }, [resolve]);

  const accountLabel = user?.email ?? "esta cuenta";
  async function recoverFromServer() {
    if (state.status !== "blocked" || !state.recovery || !billingOwnerId) return;
    const recovery = state.recovery;
    if (recovery.scope.ownerScope !== ownerId || !userId) return;
    const sequence = ++resolutionSequence.current;
    const isCurrent = () => resolutionSequence.current === sequence;
    setState({ status: "recovering" });
    setActiveWorkspaceOwnerScope(ownerId, billingOwnerId);
    try {
      const { recoverIndexedWorkspaceFromServer } = await import("@/lib/workspace-history/repair-indexed-workspace");
      await recoverIndexedWorkspaceFromServer({
        scope: recovery.scope, previousRaw: recovery.raw, billingOwner: billingOwnerId, isCurrent,
      });
      if (isCurrent()) await resolve();
    } catch (error) {
      if (!isCurrent()) return;
      setActiveWorkspaceOwnerScope(null);
      setState({
        status: "blocked", recovery,
        message: error instanceof Error ? error.message : "No se pudo completar la descarga del servidor.",
      });
    }
  }
  const review = state.status === "review_required" ? state : null;
  const summaryText = useMemo(() => {
    if (!review?.summary)
      return "No se pudo leer el resumen de la copia local.";
    const value = review.summary;
    return `${value.documents} documentos, ${value.customers} clientes, ${value.suppliers} proveedores y ${value.expenses} gastos.`;
  }, [review]);

  function confirmLocalOwnership() {
    if (!review || !confirmed) return;
    let readyScope = review.resolution.scope;
    const copied = claimWorkspaceStorageCandidate({
      scope: review.resolution.scope,
      candidateStorageKey: review.resolution.candidateStorageKey,
      source: "confirmed_local",
      storage: localStorage,
    });
    if (
      !copied &&
      review.resolution.candidateStorageKey === LEGACY_APP_DATA_STORAGE_KEY
    ) {
      const inPlaceScope = adoptLegacyWorkspaceInPlace({
        ownerScope: review.resolution.scope.ownerScope,
        storage: localStorage,
      });
      if (inPlaceScope) readyScope = inPlaceScope;
    }
    if (!copied && readyScope === review.resolution.scope) {
      setState({
        status: "blocked",
        message: "El navegador no pudo confirmar la copia local.",
      });
      return;
    }
    claimLegacyAuxiliaryData(review.resolution.scope.ownerScope);
    setActiveWorkspaceOwnerScope(readyScope.ownerScope, billingOwnerId);
    setState({ status: "ready", scope: readyScope });
  }

  function startFromServer() {
    if (!review) return;
    if (
      review.summary &&
      review.summary.documents > 0 &&
      !window.confirm(
        `Esta opción apartará la copia local de ${review.summary.businessName} con ${review.summary.documents} documentos y reconstruirá este navegador desde el servidor. Las facturas anteriores a la migración pueden no estar aún en el servidor. Úsala solo si estos datos locales no pertenecen a la cuenta actual. ¿Continuar?`,
      )
    ) {
      return;
    }
    if (
      !preserveWorkspaceStorageCandidate({
        ownerScope: review.resolution.scope.ownerScope,
        candidateStorageKey: review.resolution.candidateStorageKey,
        storage: localStorage,
      })
    ) {
      setState({
        status: "blocked",
        message:
          "No se pudo conservar la copia local anterior. No se ha reemplazado nada.",
      });
      return;
    }
    const initialized = initializeWorkspaceStorage({
      scope: review.resolution.scope,
      initialRaw: emptyWorkspaceRaw(),
      source: "server",
      storage: localStorage,
      requireServerAdoption: true,
    });
    if (!initialized) {
      setState({
        status: "blocked",
        message:
          "No se pudo crear la copia aislada del servidor. La copia anterior sigue conservada.",
      });
      return;
    }
    setActiveWorkspaceOwnerScope(
      review.resolution.scope.ownerScope,
      billingOwnerId,
    );
    setState({ status: "ready", scope: review.resolution.scope });
  }

  const readyMatchesSession =
    state.status !== "ready" ||
    (ownerId
      ? state.scope.kind === "user" && state.scope.ownerScope === ownerId
      : state.scope.kind !== "user");

  if (state.status === "ready" && readyMatchesSession) {
    return (
      <WorkspaceStorageProvider scope={state.scope}>
        {children(state.scope, recoveryOwnerScopes)}
      </WorkspaceStorageProvider>
    );
  }

  if (state.status === "review_required") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10 text-slate-950">
        <section className="w-full max-w-2xl rounded-lg border border-amber-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
              <HardDrive className="h-6 w-6" />
            </span>
            <div>
              <h1 className="text-xl font-black">
                Confirma qué datos son tuyos
              </h1>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                Este navegador contiene una copia creada antes de que Factu
                separase los datos por cuenta. No se subirá ni reemplazará nada
                hasta que elijas.
              </p>
            </div>
          </div>

          <div className="mt-6 border-y border-slate-200 py-5">
            <p className="text-sm font-bold text-slate-500">Sesión actual</p>
            <p className="mt-1 font-black">{accountLabel}</p>
            <p className="mt-4 text-sm font-bold text-slate-500">
              Copia local encontrada
            </p>
            <p className="mt-1 text-lg font-black">
              {state.summary?.businessName ?? "Copia local sin identificar"}
            </p>
            {state.summary?.nif ? (
              <p className="mt-1 text-sm text-slate-600">
                NIF: {state.summary.nif}
              </p>
            ) : null}
            <p className="mt-2 text-sm text-slate-600">{summaryText}</p>
          </div>

          <label className="mt-6 flex cursor-pointer items-start gap-3 text-sm font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-1 h-4 w-4"
            />
            Confirmo que esta copia local pertenece a {accountLabel}.
          </label>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={!confirmed}
              onClick={confirmLocalOwnership}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ShieldCheck className="h-5 w-5" />
              Usar esta copia local
            </button>
            <button
              type="button"
              onClick={startFromServer}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 font-bold text-slate-800 hover:bg-slate-50"
            >
              <Database className="h-5 w-5" />
              Estos datos no son míos: usar servidor
            </button>
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            Usa el servidor solo cuando la copia mostrada no pertenezca a esta
            cuenta. Se conservará aparte, pero el servidor puede no incluir aún
            facturas anteriores a la migración central.
          </p>
          <button
            type="button"
            onClick={() => void signOutAuthSession()}
            className="mt-5 inline-flex min-h-10 items-center gap-2 text-sm font-bold text-slate-600 hover:text-slate-950"
          >
            <LogOut className="h-4 w-4" />
            Cerrar sesión
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 text-slate-950">
      <section className="w-full max-w-md text-center">
        {state.status === "blocked" ? (
          <>
            <h1 className="text-xl font-black">No hemos tocado tus datos</h1>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              {state.message}
            </p>
            {state.recovery && state.recovery.scope.ownerScope === ownerId ? (
              <button
                type="button"
                onClick={() => void recoverFromServer()}
                className="mx-auto mt-6 flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-5 font-bold text-white hover:bg-blue-700"
              >
                <Database className="h-5 w-5" />
                Recuperar desde el servidor
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                void (companyError ? refreshCompanies() : resolve())
              }
              className={state.recovery ? "mt-2 inline-flex min-h-11 items-center justify-center gap-2 px-5 font-bold text-slate-700" : "mt-6 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 font-bold text-white hover:bg-blue-700"}
            >
              <RefreshCw className="h-5 w-5" />
              Reintentar
            </button>
          </>
        ) : (
          <>
            <RefreshCw className="mx-auto h-7 w-7 animate-spin text-blue-600" />
            <p className="mt-4 font-bold">{state.status === "recovering" ? "Descargando la copia confirmada del servidor" : "Preparando los datos de tu empresa"}</p>
          </>
        )}
      </section>
    </main>
  );
}
