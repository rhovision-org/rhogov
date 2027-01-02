// Does this node finish a write when nobody else is using it?
//   npx tsx tests/finality-check.ts https://playground.rhobot.net
// Nearly every browser test starts a community, which waits for finality. On a node that
// makes a block only when a deploy arrives, and needs later blocks to call one final, each
// of those tests waits out its full time and the run is cancelled with no report. One empty
// deploy answers the question first. It sends no more than one: extra deploys would push the
// chain along and hide a fault that a person using RhoGov there also meets.
import { RNode } from "../src/chain/node";
import { KEYS } from "./e2e/helpers";

const url = process.argv[2], LIMIT = 180_000; // the same wait as settle() in e2e/helpers.ts
if (!url) throw new Error("Usage: tsx tests/finality-check.ts <node url>");
const genesis = await new RNode(url).genesis();
const node = new RNode(url, genesis ?? undefined);
const sig = await node.submit("Nil", KEYS.Alice, 10_000);
const start = Date.now();
let status = "waiting", problem = "";
while (status === "waiting" && Date.now() - start < LIMIT) {
  await new Promise((r) => setTimeout(r, 3000));
  // Until the deploy is in a block the node may not know it: keep asking, and report the last answer.
  try { status = await node.deployStatus(sig); problem = ""; } catch (e) { problem = ` Last error: ${(e as Error).message}`; }
}
const took = `${Math.round((Date.now() - start) / 1000)}s`;
if (status === "landed") console.log(`${url} finalized a lone deploy in ${took}`);
else {
  const why = status === "waiting"
    ? `did not finalize a lone deploy within ${took}, so starting a community there does not finish. See rhovision-org/rholo#822.`
    : `reported a lone empty deploy as ${status} after ${took}.`;
  console.log(`::error title=The node does not finish writes::${url} ${why} Deploy ${sig}.${problem}`);
  process.exitCode = 1;
}
