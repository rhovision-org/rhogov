// Decision records on the Playground, from the command line (quantum-os#420, gate A3).
//
//   npx tsx scripts/playground-decisions.ts check   [--pin public/playground-decisions.json]
//   npx tsx scripts/playground-decisions.ts ensure  [--pin public/playground-decisions.json]
//   npx tsx scripts/playground-decisions.ts publish <64-hex key> <file>     (key: RHOGOV_KEY)
//   npx tsx scripts/playground-decisions.ts read    <rev address>/qos-decision-<64 hex>
//
//   npx tsx scripts/playground-decisions.ts survey  [--from <block>]
//   npx tsx scripts/playground-decisions.ts adopt   <install signature> [--pin public/playground-decisions.json]
//
// check   Read-only. Exit 0 when the pin names a live contract on the live genesis,
//         2 when the Playground was reset or the contract is missing, 1 when the node
//         is unreachable or serves another network.
// ensure  resume a durable signed receipt first, otherwise check the pin. Only on a
//         stale/missing pin, fund a throwaway key, install Channel/2 and verify a smoke.
//         Never retry an uncertain signed install/smoke with a new signature.
//         Live repair requires explicit --receipt outside the published artifact.
//         A node that makes blocks only when a deploy arrives never finalizes its newest
//         one, so while a write waits for finality this sends a few empty `Nil` deploys.
// survey  Read-only. Whether the node keeps making blocks, how far finality lags, and every
//         Channel/2 install already on the chain made by this exact program.
// adopt   Sends nothing to the node. Pins a finalized install `survey` found, after
//         checking that its contract answers.
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";
import {
  PLAYGROUND, assertDecisionIdentity, assertFreshDecisionAdmission, checkDecisionPin, installDecisionRegistry, resumeDecisionRegistry, parseDecisionPin, decisionId,
  publishDecision, readDecision, surveyDecisionChain, type DecisionPin,
} from "../src/chain/decisions";
import { generateKey, isValidKey, revAddressOf } from "../src/chain/keys";
import { RNode } from "../src/chain/node";
import { DecisionJournal, durableJson, type PendingDecision } from "./decision-receipt";

const args = process.argv.slice(2);
const flag = (name: string, dflt: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const pinPath = flag("--pin", "public/playground-decisions.json");
// --node points at a disposable localnet in CI; the published pin is always the Playground's.
const endpoint = flag("--node", PLAYGROUND).replace(/\/+$/, "");
const receiptPath = flag("--receipt", "");
const from = Number(flag("--from", "1"));
const journal = new DecisionJournal(receiptPath || pinPath + ".pending.json", endpoint);
const [cmd, ...rest] = args;
const log = (...m: unknown[]) => console.error(...m);

function loadPin(): DecisionPin | null {
  if (!existsSync(pinPath)) return null;
  return parseDecisionPin(JSON.parse(readFileSync(pinPath, "utf8")), endpoint);
}

async function check(): Promise<number> {
  const pin = loadPin();
  if (!pin) {
    const status = await new RNode(endpoint).status().catch(() => null);
    if (!status) { log("no pin, and the Playground is unreachable"); return 1; }
    log(`no pin at ${pinPath}`);
    return 2;
  }
  const r = await checkDecisionPin(pin);
  console.log(JSON.stringify({ pin: pinPath, channels: pin.channels, genesis: pin.genesisBlockHash, ...r }));
  return r.ok ? 0 : r.reason === "reset" || r.reason === "no-contract" ? 2 : 1;
}

async function fund(key: string, approvedGenesis?: string) {
  // Settlement checks compare against the chain's genesis, so the node must know it.
  const genesis = (await new RNode(endpoint).genesis())?.toLowerCase() ?? undefined;
  if (approvedGenesis && genesis !== approvedGenesis) throw new Error("Cannot verify the approved Playground identity; do not fund");
  const node = new RNode(endpoint, genesis);
  const addr = revAddressOf(key);
  const have = await node.balance(addr).catch(() => null);
  if (have && have > 0) { log(`${addr} already holds ${have} dust`); return; }
  if (approvedGenesis && await assertFreshDecisionAdmission(endpoint) !== approvedGenesis)
    throw new Error("Cannot verify the approved Playground identity; do not fund");
  const reply = await node.faucet(addr);
  log(`faucet → ${addr}: ${reply}`);
  let drip = "";
  try { drip = String(JSON.parse(reply)?.deployId ?? ""); } catch { /* not JSON: no id to follow */ }
  // Follow the drip's own deploy as well as the balance: a failed drip is reported, not waited out.
  for (let i = 0; i < 80; i++) {
    let state = "unknown";
    if (/^[a-f0-9]{16,200}$/.test(drip)) {
      try { state = await node.deployStatus(drip); } catch (e) { state = `status read failed: ${(e as Error).message}`; }
      if (state === "failed") throw new Error(`faucet drip ${drip} finalized with an error`);
    }
    let b: number | null = null, berr = "";
    try { b = await node.balance(addr); } catch (e) { berr = (e as Error).message; }
    if (b && b > 0) { log(`funded: ${b} dust`); return; }
    if (i % 6 === 0) log(`waiting for funds: drip ${state}, balance ${b ?? `unknown ${berr}`}`);
    await new Promise((r) => setTimeout(r, 7500));
  }
  throw new Error("faucet funds did not arrive within 10 minutes");
}

/**
 * Follow a write's progress and, while it sits included but not final, send an empty deploy
 * every `everyMs` (at most `max`) so the node makes the later blocks finality needs.
 */
export function finalityNudger(send: () => Promise<void>, { everyMs = 20_000, max = 12, now = Date.now } = {}) {
  let last = 0, sent = 0, busy = false;
  return (state: string) => {
    if (state !== "finalizing") return;
    last ||= now(); // give the node one interval to finalize on its own
    if (busy || sent >= max || now() - last < everyMs) return;
    last = now(); sent++; busy = true;
    send().then(() => log(`finality: sent empty deploy ${sent} of at most ${max}`),
      (e) => log(`finality: empty deploy failed: ${(e as Error).message}`)).finally(() => { busy = false; });
  };
}

async function sendNil(endpoint: string, genesis: string, key: string): Promise<void> {
  await new RNode(endpoint, genesis).submit("Nil", key, 10_000);
}

const ensureIO = {
  nudge: sendNil,
  check, fund, admitFresh: assertFreshDecisionAdmission, install: installDecisionRegistry, resume: resumeDecisionRegistry,
  identity: assertDecisionIdentity, publish: publishDecision, read: readDecision,
  newKey: () => process.env.RHOGOV_KEY && isValidKey(process.env.RHOGOV_KEY) ? process.env.RHOGOV_KEY : generateKey(),
  outcome: (endpoint: string, genesis: string, sig: string, onTick?: (s: string) => void) => new RNode(endpoint, genesis).outcome(sig, { onTick }),
};
export async function ensure(journal: DecisionJournal, endpoint: string, pinPath: string, io = ensureIO): Promise<number> {
  return journal.locked(async () => {
    let pending = journal.read();
    let key: string | undefined;
    const freshKey = io.newKey;
    // One funded throwaway key for whatever a resumed receipt still has to send.
    let funding: Promise<string> | undefined;
    const fundedKey = () => key ? Promise.resolve(key) : funding ??= (async () => {
      const k = freshKey();
      try { await io.fund(k); } catch (e) { funding = undefined; throw e; }
      return key = k;
    })();
    const nudge = finalityNudger(async () => {
      if (!pending) return;
      const genesis = pending.stage === "install" ? pending.receipt.genesisBlockHash : pending.pin.genesisBlockHash;
      await io.nudge(endpoint, genesis, await fundedKey());
    });
    const tick = (prefix: string, state: string) => {
      log(`${prefix}: ${state}`);
      nudge(state);
      if (state === "submitted" && pending && pending.stage !== "installed") {
        pending = { ...pending, admission: "acknowledged" };
        journal.write(pending);
      }
    };
    if (!pending) {
      const approvedGenesis = await io.admitFresh(endpoint);
      const state = await io.check();
      if (state !== 2) return state;
      key = freshKey();
      await io.fund(key, approvedGenesis);
      if (await io.admitFresh(endpoint) !== approvedGenesis)
        throw new Error("Cannot verify the approved Playground identity; do not install");
      const pin = await io.install(key, endpoint, (s) => tick("install", s), (receipt) => {
        pending = { stage: "install", receipt, admission: "unknown" };
        journal.write(pending); // before POST, not after observing acceptance
      }, approvedGenesis);
      pending = { stage: "installed", pin };
      journal.write(pending);
    }
    if (pending.stage === "install") {
      log(`resuming existing install ${pending.receipt.installDeploy}; no new install POST`);
      const pin = await io.resume(pending.receipt, (s) => tick("install", s));
      pending = { stage: "installed", pin };
      journal.write(pending);
    }
    const pin = pending.pin;
    await io.identity(pin);
    const smokeKey = createHash("sha256").update(`rhogov-decision-smoke/${pin.genesisBlockHash}`).digest("hex");
    const text = JSON.stringify({ schema: "rhogov.decision-smoke/v1", genesis: pin.genesisBlockHash, at: pin.installedAt });
    if (pending.stage === "installed") {
      const publishKey = await fundedKey();
      const publisher = revAddressOf(publishKey);
      await io.publish(pin, publishKey, smokeKey, text, {
        onTick: (s) => tick("smoke", s),
        onSubmitted: (signature) => {
          pending = { stage: "smoke", pin, signature, publisher, admission: "unknown" };
          journal.write(pending);
        },
      });
    }
    // Even a newly successful write is validated through its durable receipt.
    const smoke = journal.read();
    if (!smoke || smoke.stage !== "smoke") throw new Error("No signed smoke receipt was made");
    const id = decisionId(smoke.publisher, smokeKey);
    const result = await io.outcome(endpoint, pin.genesisBlockHash, smoke.signature, (s) => tick("smoke", s));
    if (!result.some((x) => Array.isArray(x) && x[0] === "decision-recorded" && x[1] === id && x[2] === 1))
      throw new Error("Smoke receipt did not record the expected decision");
    await io.identity(pin);
    const back = await io.read(pin, id);
    if (!back || back.owner !== smoke.publisher || back.by !== smoke.publisher || back.text !== text || !back.closed)
      throw new Error(`smoke read-back mismatch: ${JSON.stringify(back)}`);
    log(`smoke decision ${id} read back`);
    durableJson(pinPath, pin);
    journal.clear();
    console.log(JSON.stringify({ updated: pinPath, channels: pin.channels, genesis: pin.genesisBlockHash, smoke: id }));
    return 0;
  });
}

async function main(): Promise<number> {
  switch (cmd) {
    case "check": return check();
    case "survey": {
      const s = await surveyDecisionChain(endpoint, from);
      const usable = s.installs.find((i) => i.stage === "finalizedSuccess");
      const newest = usable ? await resumeDecisionRegistry(usable.receipt) : null;
      console.log(JSON.stringify({ ...s, newest, answers: newest && (await checkDecisionPin(newest)).ok, installs: s.installs.map(({ receipt, ...i }) =>
        ({ ...i, installedBy: receipt.installedBy, installedAt: receipt.installedAt, signature: receipt.installDeploy })) }, null, 2));
      if (s.autopropose === false) log("autopropose is off: the newest write cannot finalize until another deploy arrives");
      return 0;
    }
    case "adopt": {
      if (!rest[0]) { log("usage: adopt <install signature> [--pin <file>]"); return 1; }
      const approved = await assertFreshDecisionAdmission(endpoint);
      const s = await surveyDecisionChain(endpoint, from);
      if (approved && s.genesis !== approved) throw new Error("That install is on another chain");
      const found = s.installs.find((i) => i.receipt.installDeploy === rest[0]);
      if (!found) throw new Error("No install by this exact program has that signature");
      if (found.stage !== "finalizedSuccess") throw new Error(`That install is ${found.stage}, not final; choose another`);
      const pin = await resumeDecisionRegistry(found.receipt);
      const live = await checkDecisionPin(pin);
      if (!live.ok) throw new Error(`The contract does not answer (${live.reason}): ${live.detail}`);
      durableJson(pinPath, pin);
      console.log(JSON.stringify(pin, null, 2));
      return 0;
    }
    case "ensure": {
      if (!receiptPath && !/^(http:\/\/(127\.0\.0\.1|localhost)(:\d+)?|https:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/.test(endpoint))
        throw new Error("Live repair requires an explicit durable --receipt outside public/dist");
      if (resolve(journal.path) === resolve(pinPath) || ["public", "dist"].some(d => resolve(journal.path).startsWith(resolve(d) + sep)))
        throw new Error("Keep pending receipts separate from the pin and outside public/dist");
      return ensure(journal, endpoint, pinPath);
    }
    case "publish": {
      const [dkey, file] = rest;
      const key = process.env.RHOGOV_KEY ?? "";
      if (!isValidKey(key) || !dkey || !file) { log("usage: RHOGOV_KEY=<hex> publish <64-hex key> <file>"); return 1; }
      const pin = loadPin();
      if (!pin) { log(`no pin at ${pinPath}`); return 1; }
      const r = await publishDecision(pin, key, dkey, readFileSync(file, "utf8"), { onTick: (s) => log(s) });
      console.log(JSON.stringify(r));
      return 0;
    }
    case "read": {
      const pin = loadPin();
      if (!pin || !rest[0]) { log("usage: read <rev address>/qos-decision-<64 hex>"); return 1; }
      const r = await readDecision(pin, rest[0]);
      console.log(JSON.stringify(r, null, 2));
      return r ? 0 : 2;
    }
    default:
      log("usage: check | survey | adopt <signature> | ensure | publish <key> <file> | read <id>");
      return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().then((code) => process.exit(code), (e) => { log(e instanceof Error ? e.message : e); process.exit(1); });
