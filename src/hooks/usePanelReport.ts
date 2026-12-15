"use client";

import { useEffect, useMemo, useState } from "react";
import { useWorkspaceStorage } from "@/context/WorkspaceStorageContext";
import type { PanelReport, PanelRequest } from "@/lib/panel-report";
import { requestPanelReport } from "@/lib/panel-report-client";
import type { ProductPeriodSelection } from "@/lib/product-period-summary";
import type { AppData } from "@/lib/types";

export function usePanelReport(
  data: AppData,
  period: ProductPeriodSelection | null,
) {
  const { storageKey } = useWorkspaceStorage();
  const {
    documents,
    expenses,
    profile: { vatExempt },
  } = data;
  const customerCount = data.customers.length;
  const referenceDate = new Date().toISOString().slice(0, 10);
  const input = useMemo(
    () => ({
      storageKey,
      request: {
        data: {
          documents,
          expenses,
          customers: { length: customerCount },
          profile: { vatExempt },
        },
        period,
        referenceDate,
      } satisfies PanelRequest,
    }),
    [
      storageKey,
      documents,
      expenses,
      customerCount,
      vatExempt,
      period,
      referenceDate,
    ],
  );

  const [snapshot, setSnapshot] = useState<{
    input: typeof input;
    report: PanelReport | null;
  } | null>(null);

  useEffect(
    () =>
      requestPanelReport(input.request, (report) => {
        setSnapshot({ input, report });
      }),
    [input],
  );

  // A render can precede effect cleanup. Never use another company's, version's
  // or period's result, even for one frame or for the visual cache.
  return snapshot?.input === input ? snapshot.report : undefined;
}
