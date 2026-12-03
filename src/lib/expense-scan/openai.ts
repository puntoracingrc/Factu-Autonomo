import { extractPdfScanHintsFromPdfBase64 } from "./pdf-table-lines";
import { buildExpenseScanPrompt } from "./prompt";
import { recoverMosquitoScreenDimensionsFromPdf } from "./mosquito-screen-dimensions";
import {
  normalizeExpenseScanAiOutputV1,
  type ExpenseScanPayload,
  type ExpenseScanPurchaseLine,
} from "./schema";
import type { ExpenseLearningHintsV1 } from "../expense-engine/contracts";
import { EXPENSE_SCAN_MAINTENANCE_MESSAGE } from "./scan-queue";

const EXPENSE_SCAN_MODEL =
  process.env.OPENAI_EXPENSE_SCAN_MODEL?.trim() || "gpt-4o";
const DEFAULT_EXPENSE_SCAN_MAX_TOKENS = 6000;
const MIN_EXPENSE_SCAN_MAX_TOKENS = 2000;
const MAX_EXPENSE_SCAN_MAX_TOKENS = 12000;

export type ExpenseScanProviderErrorCode = "SCAN_SERVICE_UNAVAILABLE";

export interface ExpenseScanExtractionResult {
  readonly data?: ExpenseScanPayload;
  readonly learningHints?: ExpenseLearningHintsV1 | null;
  readonly error?: string;
  readonly errorCode?: ExpenseScanProviderErrorCode;
}

export function isOpenAiConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

export function resolveExpenseScanMaxTokens(
  value = process.env.OPENAI_EXPENSE_SCAN_MAX_TOKENS,
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) return DEFAULT_EXPENSE_SCAN_MAX_TOKENS;

  return Math.min(
    Math.max(parsed, MIN_EXPENSE_SCAN_MAX_TOKENS),
    MAX_EXPENSE_SCAN_MAX_TOKENS,
  );
}

function normalizeWarningText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function filterWarningsAfterPdfLineExtraction(
  warnings: string[],
  pdfLineCount: number,
  businessKind?: string,
): string[] {
  if (pdfLineCount <= 0) return warnings;

  return warnings.filter((warning) => {
    const normalized = normalizeWarningText(warning);
    const looksLikeTruncatedLineWarning =
      /(primeras?\s+\d+|extraid[oa]s?\s+las?\s+primeras?)/.test(normalized) &&
      /(lineas?|productos?)/.test(normalized);
    if (looksLikeTruncatedLineWarning) return false;

    const looksLikeGenericFixedExpenseSuggestion =
      pdfLineCount > 1 &&
      businessKind !== "fixed" &&
      normalized.includes("gasto fijo");
    if (looksLikeGenericFixedExpenseSuggestion) return false;

    return true;
  });
}

function buildPdfTextHint(textRows: string): string {
  if (!textRows.trim()) return "";
  return `\n\nTexto seleccionable extraído del PDF por el servidor. Úsalo para no perder líneas de tablas largas o repetidas. Si el PDF visual y este texto difieren, prioriza el PDF visual para datos generales, pero conserva las filas de compra que aparezcan aquí:\n${textRows}`;
}

function purchaseLineMatchKey(line: ExpenseScanPurchaseLine): string {
  return [line.supplierReference, line.description]
    .filter(Boolean)
    .join(" ")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * El lector determinista de PDFs recupera mejor tablas largas, pero algunas
 * plantillas no imprimen el tipo de IVA en cada fila. Conserva el tipo que ya
 * hubiera identificado la lectura visual para no degradar un desglose mixto.
 */
export function mergePdfPurchaseLineVat(
  pdfLines: ExpenseScanPurchaseLine[],
  visualLines: ExpenseScanPurchaseLine[] = [],
): ExpenseScanPurchaseLine[] {
  const pdfKeyCounts = new Map<string, number>();
  const visualKeyCounts = new Map<string, number>();
  for (const line of pdfLines) {
    const key = purchaseLineMatchKey(line);
    if (key) pdfKeyCounts.set(key, (pdfKeyCounts.get(key) ?? 0) + 1);
  }
  for (const line of visualLines) {
    const key = purchaseLineMatchKey(line);
    if (key) visualKeyCounts.set(key, (visualKeyCounts.get(key) ?? 0) + 1);
  }
  const visualByUniqueKey = new Map(
    visualLines
      .map((line) => [purchaseLineMatchKey(line), line] as const)
      .filter(
        ([key]) =>
          Boolean(key) &&
          pdfKeyCounts.get(key) === 1 &&
          visualKeyCounts.get(key) === 1,
      ),
  );

  return pdfLines.map((line) => {
    if (line.ivaPercent !== undefined) return line;
    const visual = visualByUniqueKey.get(purchaseLineMatchKey(line));
    return visual?.ivaPercent === undefined
      ? line
      : { ...line, ivaPercent: visual.ivaPercent };
  });
}

function buildScanContent(base64: string, mimeType: string, pdfTextRows = "") {
  const prompt = {
    type: "text" as const,
    text: `${buildExpenseScanPrompt()}${buildPdfTextHint(pdfTextRows)}`,
  };

  if (mimeType === "application/pdf") {
    return [
      prompt,
      {
        type: "file" as const,
        file: {
          filename: "factura.pdf",
          file_data: `data:application/pdf;base64,${base64}`,
        },
      },
    ];
  }

  return [
    prompt,
    {
      type: "image_url" as const,
      image_url: {
        url: `data:${mimeType};base64,${base64}`,
        detail: "high" as const,
      },
    },
  ];
}

export async function extractExpenseFromImage(
  base64: string,
  mimeType: string,
  signal?: AbortSignal,
): Promise<ExpenseScanExtractionResult> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    console.error("[expense-scan] Scanner provider is not configured");
    return {
      error: EXPENSE_SCAN_MAINTENANCE_MESSAGE,
      errorCode: "SCAN_SERVICE_UNAVAILABLE",
    };
  }

  const pdfHints =
    mimeType === "application/pdf"
      ? await extractPdfScanHintsFromPdfBase64(base64)
      : null;

  if (pdfHints) {
    console.info("[expense-scan] PDF text extraction result", {
      items: pdfHints.debug.itemCount,
      rows: pdfHints.debug.rowCount,
      stilCondalLines: pdfHints.stilCondal.lines.length,
      hasError: Boolean(pdfHints.debug.error),
    });
  }

  let response: Response;
  try {
    response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: EXPENSE_SCAN_MODEL,
        temperature: 0.1,
        max_tokens: resolveExpenseScanMaxTokens(),
        response_format: { type: "json_object" },
        messages: [
          {
            role: "user",
            content: buildScanContent(base64, mimeType, pdfHints?.textRows),
          },
        ],
      }),
    });
  } catch {
    console.error("[expense-scan] Scanner provider request failed", {
      reason: "NETWORK_ERROR",
    });
    return {
      error: EXPENSE_SCAN_MAINTENANCE_MESSAGE,
      errorCode: "SCAN_SERVICE_UNAVAILABLE",
    };
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; type?: string };
    };
    console.error("[expense-scan] Scanner provider rejected request", {
      status: response.status,
      code: body.error?.code ?? "UNKNOWN",
      type: body.error?.type ?? "UNKNOWN",
    });
    return {
      error: EXPENSE_SCAN_MAINTENANCE_MESSAGE,
      errorCode: "SCAN_SERVICE_UNAVAILABLE",
    };
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    return {
      error: "La IA no devolvió datos. Prueba con otra foto o PDF más legible.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { error: "No se pudo interpretar la respuesta. Inténtalo de nuevo." };
  }

  const output = normalizeExpenseScanAiOutputV1(parsed);
  if (!output) {
    return {
      error:
        "No se encontraron datos suficientes (proveedor, descripción o importe). Revisa el archivo.",
    };
  }
  const data = output.expense;

  if (pdfHints?.stilCondal.lines.length) {
    const pdfLines = pdfHints.stilCondal;
    const visualLines = data.expense.purchaseLines ?? [];
    const currentLineCount = visualLines.length;
    if (pdfLines.lines.length > currentLineCount) {
      const mergedLines = mergePdfPurchaseLineVat(pdfLines.lines, visualLines);
      data.expense.purchaseLines = mergedLines;
      data.warnings = filterWarningsAfterPdfLineExtraction(
        data.warnings,
        pdfLines.lines.length,
        data.expense.businessKind,
      );
      data.warnings.push(...pdfLines.warnings);
      if (mergedLines.some((line) => line.ivaPercent === undefined)) {
        data.warnings.push(
          "Revisa el IVA de cada línea: el lector del PDF recuperó filas sin tipo individual.",
        );
      }
    }
  }

  if (pdfHints?.textRows && data.expense.purchaseLines?.length) {
    data.expense.purchaseLines = recoverMosquitoScreenDimensionsFromPdf(
      data.expense.purchaseLines,
      pdfHints.textRows,
    );
  }

  return { data, learningHints: output.learningHints };
}

export async function fileToBase64(file: File): Promise<string> {
  const buffer = Buffer.from(await file.arrayBuffer());
  return buffer.toString("base64");
}
