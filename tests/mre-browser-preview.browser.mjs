import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chromium } from "@playwright/test";

const raw = await readFile(new URL("./qlf_vectors.json", import.meta.url));
assert.equal(createHash("sha256").update(raw).digest("hex"),
  "99b85c395e792eed8b30708d493c03f87d778965634b6db449a04d77759d832f");
const { vectors } = JSON.parse(raw);
assert.equal(vectors.length, 12);

test("source-built actual WebWASM through standalone browser preview, 12 vectors", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    // In-memory local fixtures only: no outbound service or live node.
    const site = "http://mre-preview.invalid/";
    const assets = new Map([
      ["/", ["index.html", "text/html"]],
      ["/preview.js", ["preview.js", "text/javascript"]],
      ["/mre_core_bg.wasm", ["mre_core_bg.wasm", "application/wasm"]],
    ]);
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(site).origin) return route.abort();
      const asset = assets.get(url.pathname);
      if (!asset) return route.fulfill({ status: 404, body: "" });
      await route.fulfill({ status: 200, contentType: asset[1],
        body: await readFile(new URL("../tools/mre-preview/dist/" + asset[0], import.meta.url)) });
    });
    await page.goto(site);
    const calculate = page.getByRole("button", { name: "Calculate" });
    const output = page.locator("pre");
    await calculate.waitFor({ state: "visible" });
    assert(await calculate.isEnabled(), "actual initialized WASM is required");
    for (const v of vectors) {
      await page.getByLabel("Prior P(H)").fill(v.prior);
      await page.getByLabel("Likelihood P(E | H)").fill(v.p_E_given_H);
      await page.getByLabel("Likelihood P(E | not H)").fill(v.p_E_given_notH);
      await calculate.click();
      // The result contains the exact entered vector, so previous output cannot satisfy the check.
      await page.waitForFunction(input => {
        try {
          const value = JSON.parse(document.querySelector("pre").textContent);
          return value.input.prior === input.prior &&
            value.input.likelihoodGivenH === input.likelihoodGivenH &&
            value.input.likelihoodGivenNotH === input.likelihoodGivenNotH;
        } catch { return false; }
      }, { prior: v.prior, likelihoodGivenH: v.p_E_given_H, likelihoodGivenNotH: v.p_E_given_notH });
      const result = JSON.parse(await output.textContent());
      assert.deepEqual(result.output, { evidence: v.evidence, posteriorGivenE: v.posterior_given_E,
        posteriorGivenNotE: v.posterior_given_notE });
      assert.equal(result.mode, "read-only");
      assert.equal(result.appliedToTally, false);
    }
    console.log("Actual browser Profile A vectors: 12/12");
    await context.close();
  } finally {
    await browser.close();
  }
});
