export function isBrowserStorageQuotaError(error: unknown): boolean {
  const cause = error as { name?: unknown; code?: unknown } | null;
  return cause?.name === "QuotaExceededError" ||
    cause?.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    Number(cause?.code) === 22 || Number(cause?.code) === 1014;
}
