import { build } from "esbuild";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFile, writeFile, mkdir, copyFile, readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";

const source = "src/ticket-app";
const out = "public/tickets";
await mkdir(out, { recursive: true });
for (const file of await readdir(out, { withFileTypes: true })) {
  if (file.isFile()) await unlink(join(out, file.name));
}
const result = await build({ entryPoints: [join(source, "app.ts")], outdir: out,
  entryNames: "app-[hash]", bundle: true, minify: true, format: "esm", target: "es2022",
  metafile: true, legalComments: "none", define: { "process.env.NODE_ENV": '"production"' } });
const [entry, metadata] = Object.entries(result.metafile.outputs).find(([, value]) => value.entryPoint);
const html = await readFile(join(source, "index.html"), "utf8");
await writeFile(join(out, "index.html"), html.replace("__JS__", basename(entry)).replace("__CSS__", basename(metadata.cssBundle)));
for (const name of ["icon.svg", "manifest.webmanifest"]) await copyFile(join(source, name), join(out, name));
const icon = await loadImage(await readFile(join(source, "icon.svg")));
for (const size of [192, 512]) {
  const canvas = createCanvas(size, size);
  canvas.getContext("2d").drawImage(icon, 0, 0, size, size);
  await writeFile(join(out, `icon-${size}.png`), canvas.toBuffer("image/png"));
}
const files = (await readdir(out)).sort();
const hash = createHash("sha256");
for (const file of files) hash.update(await readFile(join(out, file)));
const sw = await readFile(join(source, "sw.js"), "utf8");
await writeFile(join(out, "sw.js"), sw.replace("__VERSION__", hash.digest("hex").slice(0, 16))
  .replace("__SHELL__", JSON.stringify(files.map(file => "/tickets/" + file))));
