// Opt-in build only; do not alter the ordinary RhoGov application build.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const vectors = await readFile(new URL("../../tests/qlf_vectors.json", import.meta.url));
const expectedVectors = "99b85c395e792eed8b30708d493c03f87d778965634b6db449a04d77759d832f";
if (createHash("sha256").update(vectors).digest("hex") !== expectedVectors)
  throw new Error("Profile A vector fixture differs from the qualified source");
// The WASM digest is printed, not required: it varies with the Rust release and cargo home path.
await import("./build.mjs");
