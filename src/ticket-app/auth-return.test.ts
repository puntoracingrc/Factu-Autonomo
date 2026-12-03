import { beforeEach, describe, expect, it, vi } from "vitest";
import { startTicketLogin, ticketReturnUrl } from "./auth-return";

const origin = "https://fast.facturacion-autonomos.app";
const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
} as Storage;

describe("return from the shared Google login", () => {
  beforeEach(() => values.clear());

  it("only sends the ticket login back to its fixed URL and consumes it once", () => {
    const url = new URL(startTicketLogin(origin, storage));
    expect(url.pathname).toBe("/rapido/index.html");
    url.search = "?code=sample&next=https%3A%2F%2Fexample.test";
    expect(ticketReturnUrl(url, storage)).toBe(origin + "/tickets/index.html?code=sample");
    expect(ticketReturnUrl(url, storage)).toBeNull();
  });

  it("does not divert ordinary Fast navigation, an implicit Fast login or an expired ticket login", () => {
    const started = Date.now();
    vi.spyOn(Date, "now").mockReturnValueOnce(started);
    startTicketLogin(origin, storage);
    for (const path of ["/rapido/index.html", "/rapido/index.html#access_token=synthetic", "/other?code=sample"]) {
      expect(ticketReturnUrl(new URL(path, origin), storage)).toBeNull();
    }
    expect(ticketReturnUrl(new URL("/rapido/index.html?code=sample", origin), storage, started + 31 * 60_000)).toBeNull();
    vi.restoreAllMocks();
  });
});
