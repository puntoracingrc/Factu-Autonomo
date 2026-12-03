import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { chromium } from "playwright";

assert(process.argv.includes("--local"), "Use --local with the built ticket app.");
const actor = randomUUID(), companyId = randomUUID(), id = randomUUID();
const root = path.resolve("public/tickets");
const uploads = [];
const server = http.createServer(async (req, res) => {
  const uri = new URL(req.url, "http://127.0.0.1").pathname;
  const json = (body, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (uri === "/api/factu-rapido/config") return json({ url: "http://127.0.0.1:9090", anonKey: "synthetic-only" });
  if (uri === "/api/factu-rapido/ticket") {
    if (req.method === "GET") return json({ companyName: "Empresa de prueba SL", companyId, actorId: actor });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    uploads.push({ body, company: req.headers["x-factu-company-id"], mime: req.headers["content-type"] });
    // The first acknowledgement is lost. The second acknowledges the same durable receipt.
    if (uploads.length === 1) return json({ error: "Conexión interrumpida." }, 503);
    const sha256 = uploads.length === 3 ? "0".repeat(64) : createHash("sha256").update(body).digest("hex");
    return json({ companyId, id, status: "pending", size: body.length, sha256, duplicate: uploads.length === 2 });
  }
  const file = path.resolve(root, path.basename(uri));
  if (!uri.startsWith("/tickets/")) { res.writeHead(404).end(); return; }
  try {
    const data = await readFile(file);
    const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
    res.writeHead(200, { "Content-Type": types[path.extname(file)] }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const jwt = encode({ alg: "HS256" }) + "." + encode({ sub: actor, session_id: randomUUID(), exp }) + ".dGVzdA";
  await context.addInitScript(session => localStorage.setItem("sb-127-auth-token", JSON.stringify(session)), {
    access_token: jwt, refresh_token: "synthetic", expires_at: exp, token_type: "bearer", user: { id: actor, aud: "authenticated" },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin + "/tickets/index.html");
  await page.getByText("Empresa de prueba SL").waitFor();
  assert.equal(await page.locator("#camera-file").getAttribute("capture"), "environment");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const canvas = createCanvas(360, 240), ctx = canvas.getContext("2d");
  ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "black"; ctx.font = "22px sans-serif";
  ["PARKING DE PRUEBA", "04/12/2026", "Base 5,00 EUR", "IVA 21% 1,05 EUR", "TOTAL 6,05 EUR"].forEach((line, i) => ctx.fillText(line, 14, 35 + i * 36));
  const body = canvas.toBuffer("image/png");
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Hacer foto" }).click();
  await (await choose).setFiles({ name: "parking.png", mimeType: "image/png", buffer: body });
  await page.getByText(/La foto sigue en esta pantalla/).waitFor();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await page.getByText("Esta foto ya estaba en el buzón de Gastos.").waitFor();
  for (const upload of uploads) {
    assert.equal(upload.company, companyId);
    assert.deepEqual(upload.body, body);
  }
  const large = Buffer.concat([body, Buffer.alloc(4 * 1024 * 1024)]);
  await page.locator("#gallery-file").setInputFiles({ name: "parking-grande.png", mimeType: "image/png", buffer: large });
  await page.getByText(/No se pudo verificar la copia de la foto/).waitFor();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await page.getByText(/Ticket recibido.*tamaño reducido/).waitFor();
  assert.equal(uploads.length, 4);
  assert.equal(uploads[3].mime, "image/jpeg");
  assert.ok(uploads[3].body.length < 4 * 1024 * 1024);
  assert.deepEqual(uploads[3].body, uploads[2].body);
  const install = await page.evaluate(async () => {
    const sw = await navigator.serviceWorker.ready;
    const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
    const cache = await caches.open((await caches.keys()).find(key => key.startsWith("factu-ticket-")));
    return { manifest, scope: new URL(sw.scope).pathname, paths: (await cache.keys()).map(req => new URL(req.url).pathname) };
  });
  assert.equal(install.manifest.id, "/tickets/");
  assert.equal(install.manifest.scope, install.scope);
  assert.ok(install.paths.every(p => p.startsWith("/tickets/") && !p.includes("parking")));
  assert.deepEqual(errors, []);
  console.log("Chrome móvil: cámara, galería, reintento sin duplicado, compresión, verificación del original e instalación independiente comprobados.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
