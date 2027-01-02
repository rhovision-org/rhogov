import { build } from "esbuild";
import { mkdir, copyFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const path = name => fileURLToPath(new URL(name, import.meta.url));
const wasm = await readFile(path("./generated/mre_core_bg.wasm"));
const digest = createHash("sha256").update(wasm).digest("hex");
if (process.env.MRE_WASM_SHA256 && process.env.MRE_WASM_SHA256 !== digest)
  throw new Error("Generated Profile A artifact digest did not match the selected build");
await mkdir(path("./dist"), { recursive: true });
await build({ entryPoints: [path("./browser-entry.ts")], bundle: true, format: "esm",
  platform: "browser", target: "es2022", outfile: path("./dist/preview.js") });
await copyFile(path("./index.html"), path("./dist/index.html"));
await copyFile(path("./generated/mre_core_bg.wasm"), path("./dist/mre_core_bg.wasm"));
console.log("Standalone Profile A WASM build digest", digest);
