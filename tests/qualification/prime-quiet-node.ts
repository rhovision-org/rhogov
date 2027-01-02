// A disposable node that proposes only when a deploy arrives has no finalized block, and so
// no faucet, until a few deploys land. Send empty ones from a genesis-funded key until it does.
//   RHOGOV_KEY=<hex> npx tsx tests/qualification/prime-quiet-node.ts
import { RNode } from "../../src/chain/node";

const url = "http://127.0.0.1:40403";
const genesis = await new RNode(url).genesis();
const node = new RNode(url, genesis ?? undefined);
const finalized = async () => (await fetch(`${url}/api/last-finalized-block`)).ok;
for (let i = 0; i < 20 && !(await finalized()); i++) {
  await node.submit("Nil", process.env.RHOGOV_KEY!, 10_000);
  await new Promise((r) => setTimeout(r, 4000));
}
if (!(await finalized())) throw new Error("The quiet node never finalized a block");
console.log("quiet node is ready");
