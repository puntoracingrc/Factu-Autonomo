import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoWorkspaceData } from "./demo-workspace";
import { buildProductBusinessSummary } from "./product-business-summary";
import {
  buildProductPeriodSummary,
  getDefaultProductPeriod,
} from "./product-period-summary";
import { collectAppRecommendations } from "./recommendations";
import { calculatePanelReport, type PanelRequest } from "./panel-report";
import { requestPanelReport } from "./panel-report-client";

const referenceDate = "2026-07-24";
const date = new Date(referenceDate + "T12:00:00Z");
const period = getDefaultProductPeriod(date);

function sample() {
  const data = createDemoWorkspaceData(date);
  const request: PanelRequest = {
    data: {
      documents: data.documents,
      expenses: data.expenses,
      customers: { length: data.customers.length },
      profile: { vatExempt: data.profile.vatExempt },
    },
    period,
    referenceDate,
  };
  return { data, request };
}

function fakeWorker() {
  return { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
}

describe("panel en segundo plano", () => {
  afterEach(() => vi.useRealTimers());

  it.each(["month", "quarter", "year", "all"] as const)(
    "conserva los datos de %s, los cobros y el número exacto de avisos",
    (kind) => {
      const { data, request } = sample();
      const original = structuredClone(data);
      const selection = { ...period, kind };
      const result = calculatePanelReport(
        structuredClone({ ...request, period: selection }),
      );
      expect(result.periodSummary).toEqual(
        buildProductPeriodSummary(data, selection),
      );
      expect(result.recentSummary).toEqual(buildProductBusinessSummary(data));
      const context = { data, referenceDate };
      const nonInvoices = collectAppRecommendations(context, {
        includeInvoicePayments: false,
      });
      expect(nonInvoices.length + result.invoiceAlertCount).toBe(
        collectAppRecommendations(context).length,
      );
      expect(result.invoiceAlertCount).toBeGreaterThan(0);
      expect(data).toEqual(original);
    },
  );

  it("una factura con el sello alterado tampoco suma en el informe en segundo plano", () => {
    const { data, request } = sample();
    expect(
      calculatePanelReport(request).recentSummary?.totalBilledIssued,
    ).toBeGreaterThan(0);
    data.documents[0].documentSnapshot!.snapshotHash = "invalid";
    const result = calculatePanelReport(structuredClone(request));
    expect(result.recentSummary?.totalBilledIssued).toBe(0);
    expect(result.recentSummary).toEqual(buildProductBusinessSummary(data));
  });

  it("ocultar el panel conserva avisos sin preparar el gráfico ni las tarjetas", () => {
    const { request } = sample();
    const result = calculatePanelReport({ ...request, period: null });
    expect(result).toEqual({
      invoiceAlertCount: calculatePanelReport(request).invoiceAlertCount,
      periodSummary: null,
      recentSummary: null,
    });
  });

  it("un cambio de empresa o vista cancela la tarea y descarta respuestas tardías", () => {
    const { request } = sample();
    const publish = vi.fn();
    const worker = fakeWorker();
    const stop = requestPanelReport(request, publish, () => worker);
    expect(worker.postMessage).toHaveBeenCalledWith(request);
    stop();
    worker.onmessage?.({ data: calculatePanelReport(request) } as MessageEvent);
    expect(publish).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("entrega una sola vez incluso si el navegador notifica otro evento", () => {
    const { request } = sample();
    const publish = vi.fn();
    const worker = fakeWorker();
    requestPanelReport(request, publish, () => worker);
    const result = calculatePanelReport(request);
    worker.onmessage?.({ data: result } as MessageEvent);
    worker.onmessage?.({ data: result } as MessageEvent);
    expect(publish).toHaveBeenCalledExactlyOnceWith(result);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("si falla la carga del worker conserva las mismas validaciones y se puede cancelar", () => {
    vi.useFakeTimers();
    const { request } = sample();
    const publish = vi.fn();
    const missing = () => {
      throw new Error("worker unavailable");
    };
    const stop = requestPanelReport(request, publish, missing);
    stop();
    vi.runAllTimers();
    expect(publish).not.toHaveBeenCalled();
    requestPanelReport(request, publish, missing);
    expect(publish).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      calculatePanelReport(request),
    );
  });

  it("si no hay respuesta se libera el worker y se recupera el cálculo", () => {
    vi.useFakeTimers();
    const { request } = sample();
    const publish = vi.fn();
    const worker = fakeWorker();
    requestPanelReport(request, publish, () => worker);
    vi.runAllTimers();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      calculatePanelReport(request),
    );
  });
});
