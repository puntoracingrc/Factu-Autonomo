// Supabase already allows this exact Google return on the Fast origin. Only a
// ticket-initiated PKCE callback can continue to the fixed, sibling app.
const RETURN_KEY = "factu-ticket-oauth-start";
type LoginStorage = Pick<Storage, "setItem" | "getItem" | "removeItem">;
export function startTicketLogin(origin: string, storage: LoginStorage) {
  storage.setItem(RETURN_KEY, String(Date.now()));
  return new URL("/rapido/index.html", origin).href;
}

export function ticketReturnUrl(url: URL, storage: LoginStorage, now = Date.now()): string | null {
  if (url.pathname !== "/rapido/index.html") return null;
  const hash = new URLSearchParams(url.hash.slice(1));
  if (!url.searchParams.has("code") && !url.searchParams.has("error") && !hash.has("error")) return null;
  const started = Number(storage.getItem(RETURN_KEY));
  storage.removeItem(RETURN_KEY);
  if (!started || now < started || now - started > 30 * 60_000) return null;
  const target = new URL("/tickets/index.html", url.origin);
  for (const key of ["code", "error", "error_code", "error_description"]) {
    const value = url.searchParams.get(key) ?? hash.get(key);
    if (value) target.searchParams.set(key, value);
  }
  return target.href;
}
