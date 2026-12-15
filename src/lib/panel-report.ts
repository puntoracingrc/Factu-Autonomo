import {
  buildProductBusinessSummary,
  type BusinessSummaryInput,
} from "./product-business-summary";
import {
  buildProductPeriodSummary,
  type ProductPeriodSelection,
} from "./product-period-summary";
import { invoicePaymentRecommendations } from "./recommendations";

export interface PanelRequest {
  data: BusinessSummaryInput;
  period: ProductPeriodSelection | null;
  referenceDate: string;
}

// Use the same calculations and the whole collection for relationship checks.
// Only the short lists consumed by the cards travel back to the page.
export function calculatePanelReport({
  data,
  period,
  referenceDate,
}: PanelRequest) {
  const periodSummary = period ? buildProductPeriodSummary(data, period) : null;
  return {
    periodSummary,
    recentSummary: periodSummary
      ? period?.kind === "all"
        ? periodSummary.business
        : buildProductBusinessSummary(data)
      : null,
    invoiceAlertCount: invoicePaymentRecommendations(
      data.documents,
      referenceDate,
    ).length,
  };
}

export type PanelReport = ReturnType<typeof calculatePanelReport>;
