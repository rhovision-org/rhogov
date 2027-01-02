// What each settlement stage the node reports means for a write: landed, failed,
// dropped by a finalized merge (rholo#803), or still to be waited for.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DeployFailed, RNode, StillUnknown } from "../src/chain/node";

const GENESIS = "11".repeat(32), OTHER = "22".repeat(32), BLOCK = "ab".repeat(32), SIG = "3045deadbeef";
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** A node that answers one settlement row, and an execution that succeeded in its block. */
function serve(row: Record<string, unknown>, genesis = GENESIS) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    const body = url.includes("/api/v1/deploy-settlement/") ? { deployId: SIG, blockHash: BLOCK, ...row }
      : url.includes("/api/v1/deploy-status/") ? { ProcessedWithSuccess: { deployResult: [], block: { blockHash: BLOCK } } }
      : url.endsWith("/api/blocks/0/0") ? [{ blockNumber: 0, blockHash: genesis }]
      : null;
    assert.ok(body, `unexpected request: ${url}`);
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return new RNode("http://node.test", GENESIS);
}
const REJECTED = { stage: "finalizedRejected", execution: "rejected", finalized: true, settlementConfirmed: false };

test("a deploy dropped by a finalized merge ends the wait as not recorded", async () => {
  await assert.rejects(serve(REJECTED).outcome(SIG, { timeoutMs: 5_000 }), (e: unknown) => {
    assert.ok(e instanceof DeployFailed, "a known outcome, so the receipt is cleared");
    assert.match(e.message, /conflicting action.*not recorded.*try again/);
    assert.doesNotMatch(e.message, /fee/, "the node does not say what happened to the fee");
    return true;
  });
});

test("a saved receipt reports the rejection, whatever its own block's finality", async () => {
  assert.equal(await serve(REJECTED).deployStatus(SIG), "rejected");
  assert.equal(await serve({ ...REJECTED, finalized: false }).deployStatus(SIG), "rejected");
});

test("a rejection on another chain says nothing about this deploy", async () => {
  await assert.rejects(serve(REJECTED, OTHER).deployStatus(SIG), StillUnknown);
});

test("the other stages keep their meaning", async () => {
  const status = (row: Record<string, unknown>) => serve(row).deployStatus(SIG);
  assert.equal(await status({ stage: "finalizedSuccess", finalized: true, settlementConfirmed: true }), "landed");
  assert.equal(await status({ stage: "finalizedError", finalized: true, settlementConfirmed: false }), "failed");
  assert.equal(await status({ stage: "includedUnfinalized", finalized: false, settlementConfirmed: false }), "waiting");
  assert.equal(await status({ stage: "finalityUnknown", finalized: null, settlementConfirmed: false }), "waiting");
  assert.equal(await status({ stage: "someNewStage", finalized: true, settlementConfirmed: false }), "waiting");
});
