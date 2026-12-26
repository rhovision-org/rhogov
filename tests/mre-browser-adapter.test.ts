import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeMreWebNative } from "../src/chain/mre-browser-adapter";
import { previewMre, MRE_VECTOR_SHA256 } from "../src/chain/mre-adapter";

const raw = readFileSync(new URL("./qlf_vectors.json", import.meta.url));
assert.equal(createHash("sha256").update(raw).digest("hex"), MRE_VECTOR_SHA256);
const { vectors } = JSON.parse(raw.toString());
assert.equal(vectors.length, 12);

// This is a fixture transport test, NOT a mathematical or actual WASM test.
// The existing vector supplies the response; no posterior is recalculated.
test("fixture transport preserves all 12 exact rational vectors through existing preview", async () => {
  for (const vector of vectors) {
    const input = { prior: vector.prior, likelihoodGivenH: vector.p_E_given_H,
      likelihoodGivenNotH: vector.p_E_given_notH };
    const expected = { evidence: vector.evidence, posteriorGivenE: vector.posterior_given_E,
      posteriorGivenNotE: vector.posterior_given_notE };
    let calls = 0;
    const injectedFixture = makeMreWebNative((p, a, b) => {
      calls++;
      assert.deepEqual([p, a, b], [input.prior, input.likelihoodGivenH, input.likelihoodGivenNotH]);
      return JSON.stringify(expected);
    });
    const result = await previewMre(input, injectedFixture);
    assert.equal(calls, 1);
    assert.deepEqual(result.input, input);
    assert.deepEqual(result.output, expected);
    assert.equal(result.mode, "read-only");
    assert.equal(result.appliedToTally, false);
  }
});
test("binding absent or unsuitable numeric response is not silently calculated", async () => {
  const input = { prior: "1/2", likelihoodGivenH: "1", likelihoodGivenNotH: "0" };
  await assert.rejects(() => previewMre(input), /binding unavailable/);
  await assert.rejects(() => previewMre(input, makeMreWebNative(() => JSON.stringify({
    evidence: 0.5, posteriorGivenE: "1", posteriorGivenNotE: "0",
  }))), /Invalid MrE response/);
  await assert.rejects(() => previewMre(input, makeMreWebNative(() => JSON.stringify({
    evidence: "1/2", posteriorGivenE: "3/2", posteriorGivenNotE: "0",
  }))), /Invalid native MrE response/);
});
