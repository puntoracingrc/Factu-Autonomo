import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getQuickDeviceToken } from "@/quick-app/storage";
import { quickInstaller, type QuickInstallPrompt } from "@/quick-app/install";
import { EXPENSE_ORIGINAL_MAX_BYTES, originalMimeType } from "@/lib/expense-originals/types";
import { prepareScanFile } from "@/lib/expense-scan/prepare-scan-file";
import { startTicketLogin } from "./auth-return";
import "./app.css";

type Scope = { actorId: string; companyId: string; companyName: string };
type Photo = { selected: File; file?: File; digest?: string };
const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const camera = find<HTMLButtonElement>("camera"), gallery = find<HTMLButtonElement>("gallery");
const login = find<HTMLButtonElement>("login"), retry = find<HTMLButtonElement>("retry");
const discard = find<HTMLButtonElement>("discard"), actions = find("actions"), status = find("status");
let auth: SupabaseClient | undefined;
let device = "", generation = 0, busy = false;
let scope: Scope | undefined, photo: Photo | undefined;
let uploadController: AbortController | undefined;

function message(value: string, kind = "") { status.textContent = value; status.dataset.kind = kind; }
function draw() {
  actions.hidden = !scope || Boolean(photo);
  discard.hidden = !photo || busy;
  find("company").textContent = scope?.companyName ?? "";
}
function reset() {
  generation++;
  uploadController?.abort();
  scope = undefined; photo = undefined; busy = false;
  retry.hidden = true; login.hidden = true;
  draw();
}
function showLogin() {
  reset(); login.hidden = false; message("Entra con la cuenta de tu empresa.");
}
async function open() {
  reset();
  const active = generation;
  message("Abriendo la empresa…");
  try {
    if (!auth) {
      const response = await fetch("/api/factu-rapido/config", { cache: "no-store" });
      if (!response.ok) throw new Error("No se pudo conectar con Factu.");
      const config = await response.json();
      auth = createClient(config.url, config.anonKey, { auth: {
        persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce",
      } });
      auth.auth.onAuthStateChange((event, session) => {
        if (event === "SIGNED_OUT") showLogin();
        else if (event === "SIGNED_IN" && scope && scope.actorId !== session?.user.id) {
          reset(); setTimeout(() => void open(), 0);
        }
      });
    }
    const { data } = await auth.auth.getSession();
    if (active !== generation) return;
    if (!data.session) { showLogin(); return; }
    device = await getQuickDeviceToken();
    const result = await fetch("/api/factu-rapido/ticket", { cache: "no-store", headers: {
      Authorization: "Bearer " + data.session.access_token, "X-Factu-Device-Token": device,
    } });
    const body = await result.json();
    if (active !== generation) return;
    if (result.status === 401) { showLogin(); return; }
    if (!result.ok || !body.companyId || body.actorId !== data.session.user.id)
      throw new Error(body.error ?? "No se pudo confirmar la empresa.");
    scope = body; draw(); message("");
  } catch (error) {
    if (active !== generation) return;
    message(error instanceof Error && !(error instanceof TypeError) ? error.message : "No se pudo conectar con Factu.", "error");
    retry.hidden = false;
  }
}

async function prepare(file: File): Promise<File> {
  const supported = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  const mime = file.type || originalMimeType(file.name) || "";
  if (!file.size || !supported.includes(mime))
    throw new Error("Elige una foto JPG, PNG, WebP o GIF.");
  const typed = file.type ? file : new File([file], file.name, { type: mime, lastModified: file.lastModified });
  if (typed.size <= EXPENSE_ORIGINAL_MAX_BYTES) return typed;
  if (typed.size > 32 * 1024 * 1024) throw new Error("La foto es demasiado grande. Elige una de menor resolución.");
  return (await prepareScanFile(typed)).file;
}

async function send() {
  if (busy || !photo || !scope || !auth) return;
  const current = photo, captured = scope, active = generation;
  const controller = new AbortController();
  uploadController = controller;
  busy = true; retry.hidden = true; draw(); message("Enviando la foto…");
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    current.file ??= await prepare(current.selected);
    const file = current.file;
    if (!current.digest) {
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
      current.digest = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    }
    const { data } = await auth.auth.getSession();
    if (active !== generation) return;
    if (!data.session || data.session.user.id !== captured.actorId) throw new Error("La sesión de la empresa ha cambiado.");
    const result = await fetch("/api/factu-rapido/ticket", { method: "POST", cache: "no-store", signal: controller.signal,
      headers: { Authorization: "Bearer " + data.session.access_token, "X-Factu-Company-Id": captured.companyId,
        "X-Factu-Device-Token": device, "Content-Type": file.type, "X-Factu-File-Name": encodeURIComponent(file.name) },
      body: file });
    const receipt = await result.json();
    if (active !== generation) return;
    if (!result.ok) throw new Error(receipt.error ?? "El servidor no pudo confirmar la recepción.");
    if (typeof receipt.id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(receipt.id) ||
      typeof receipt.duplicate !== "boolean" || !["pending", "processing", "processed", "ignored", "duplicate", "error"].includes(receipt.status) ||
      receipt.companyId !== captured.companyId || receipt.sha256 !== current.digest || receipt.size !== file.size)
      throw new Error("No se pudo verificar la copia de la foto.");
    photo = undefined;
    let text = receipt.duplicate ? "Esta foto ya estaba en el buzón de Gastos." : "Ticket recibido. Puedes revisarlo en Gastos.";
    if (receipt.status === "processed") text = "Este ticket ya se había guardado como gasto.";
    if (receipt.status === "ignored") text = "Este ticket ya se había descartado del buzón.";
    if (file !== current.selected && current.selected.size > EXPENSE_ORIGINAL_MAX_BYTES) text += " Se ha guardado una copia a tamaño reducido.";
    message(text, "success");
  } catch (error) {
    if (active !== generation) return;
    const reason = error instanceof Error && !(error instanceof TypeError) && error.name !== "AbortError"
      ? error.message : "No se pudo confirmar el envío. Comprueba la conexión.";
    message(reason + " La foto sigue en esta pantalla.", "error");
    retry.hidden = false;
  } finally {
    clearTimeout(timeout);
    if (active === generation) { busy = false; uploadController = undefined; draw(); }
  }
}

for (const [button, id] of [[camera, "camera-file"], [gallery, "gallery-file"]] as const) {
  const input = find<HTMLInputElement>(id);
  button.onclick = () => input.click();
  input.onchange = () => {
    const selected = input.files?.[0]; input.value = "";
    if (!selected || !scope || busy || photo) return;
    photo = { selected }; void send();
  };
}
login.onclick = async () => {
  if (!auth) return;
  login.disabled = true;
  try {
    const { error } = await auth.auth.signInWithOAuth({ provider: "google", options: {
      redirectTo: startTicketLogin(location.origin, localStorage),
    } });
    if (error) throw error;
  } catch { message("No se pudo abrir el acceso de Google. Vuelve a intentarlo.", "error"); }
  finally { login.disabled = false; }
};
retry.onclick = () => { if (photo) void send(); else void open(); };
discard.onclick = () => { if (!busy) { photo = undefined; retry.hidden = true; message(""); draw(); } };
window.addEventListener("beforeunload", event => { if (photo) { event.preventDefault(); event.returnValue = ""; } });

const install = find<HTMLButtonElement>("install"), help = find("install-help");
const standalone = matchMedia("(display-mode: standalone)");
const nav = navigator as Navigator & { standalone?: boolean; getInstalledRelatedApps?: () => Promise<{ id?: string; url?: string; platform?: string }[]> };
const installer = quickInstaller(() => {
  const { requested, busy, help: show } = installer.snapshot();
  install.hidden = requested || standalone.matches || nav.standalone === true;
  install.disabled = busy; help.hidden = !show || install.hidden;
});
install.hidden = standalone.matches || nav.standalone === true;
help.textContent = /iPad|iPhone/i.test(navigator.userAgent) ? "En Safari, pulsa Compartir y Añadir a la pantalla de inicio."
  : "En Chrome, abre el menú ⋮ y elige Añadir a la pantalla de inicio e Instalar.";
install.onclick = () => void installer.install();
window.addEventListener("beforeinstallprompt", event => installer.offer(event as QuickInstallPrompt));
window.addEventListener("appinstalled", () => installer.requested());
standalone.addEventListener("change", () => { if (standalone.matches) installer.requested(); });
void nav.getInstalledRelatedApps?.().then(apps => {
  if (apps.some(app => app.platform === "webapp" && app.url === location.origin + "/tickets/manifest.webmanifest" &&
    (!app.id || new URL(app.id, location.origin).href === location.origin + "/tickets/"))) installer.requested();
}).catch(() => undefined);
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/tickets/sw.js", { scope: "/tickets/" }).catch(() => undefined);
void open();
