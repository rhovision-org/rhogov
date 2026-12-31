// decisions.ts — decision records on the Playground (quantum-os#420 Phase 1, gate A3).
//
// A decision record is one closed, open-read Channel/2 channel holding exactly one post:
// the room's canonical decision JSON. The channel lives under its publisher's address as
// `<rev address>/qos-decision-<64 hex>`, so nobody else can write into it and, once
// closed, nobody (the publisher included) can add to it. Anyone can read it back for free.
//
// What this file adds over rgov-core is the *where*: one shared Channel/2 contract per
// Playground chain, named by a small pin file that RhoGov publishes beside its page
// (`DECISION_PIN_URL`). The Playground is a dev chain that gets reset; a reset changes its
// genesis and drops every contract. The scheduled workflow only checks the pin;
// an operator can explicitly run `scripts/playground-decisions.ts ensure` with a
// durable receipt to install and verify a replacement. Clients check the pin's genesis against the live node before they
// trust its URI, so a stale pin is refused rather than written through.

import * as core from "./rgov-core.js";
import { RNode, NodeError, type RhoValue } from "./node";
import { revAddressOf, revAddressOfPublicKey } from "./keys";

export const PLAYGROUND = "https://playground.rhobot.net";
// Operator admission, not a replacement for the contract pin or a receipt's
// original genesis. Reviewed Playground identity (block zero + shard topology),
// corroborated by BYOID's signing profile on 2026-12-31.
const PLAYGROUND_PROFILE = Object.freeze({
  networkId: "playground", shardId: "/playground",
  genesis: "04627886594c5fd5a213ef7d0caa6ec85801b32ef24b7be2e9162080d6c82cbe",
});
const RETIRED_PLAYGROUND_BUILD = "rholo node 0.1.0 (a5259969a7c5673ccdfc5dad97981d0a3607fcf0)";
/** Fresh public operator writes need the reviewed identity, not first-seen trust.
 * Loopback fixtures retain their dynamic genesis. Never use this to reinterpret
 * a retained receipt: recovery checks the receipt's own genesis instead.
 */
export async function assertFreshDecisionAdmission(endpoint: string): Promise<string | undefined> {
  const base = endpoint.replace(/\/+$/, "");
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) return undefined;
  const fail = () => new DecisionError("Cannot verify the approved Playground identity; do not fund or install");
  if (base !== PLAYGROUND) throw fail();
  const get = async (path: string) => {
    const response = await fetch(base + path, {cache: "no-store", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(10_000)});
    if (!response.ok) throw fail();
    return response.json();
  };
  try {
    const status = await get("/api/status");
    const topology = await get("/api/v1/shards");
    const zero = await get("/api/blocks/0/0");
    const rows = Array.isArray(topology?.shards)
      ? topology.shards.filter((r: { shardId?: string } | null) => r?.shardId === PLAYGROUND_PROFILE.shardId) : [];
    if (status?.networkId !== PLAYGROUND_PROFILE.networkId || status?.shardId !== PLAYGROUND_PROFILE.shardId ||
        status?.version?.node === RETIRED_PLAYGROUND_BUILD ||
        topology?.primaryShard !== PLAYGROUND_PROFILE.shardId ||
        rows.length !== 1 || rows[0]?.genesisHash !== PLAYGROUND_PROFILE.genesis ||
        !Array.isArray(zero) || zero.length !== 1 || zero[0]?.blockNumber !== 0 ||
        zero[0]?.blockHash !== PLAYGROUND_PROFILE.genesis) throw fail();
    return PLAYGROUND_PROFILE.genesis;
  } catch { throw fail(); }
}
export const DECISION_PIN_SCHEMA = "rhogov.decision-registry/v1";
/** Served by RhoGov's GitHub Pages deploy from `public/playground-decisions.json`. */
export const DECISION_PIN_URL = "https://rhovision-org.github.io/rhogov/playground-decisions.json";
/** Same file straight from the repository; CORS-open and updated without a Pages deploy. */
export const DECISION_PIN_RAW_URL = "https://raw.githubusercontent.com/rhovision-org/rhogov/main/public/playground-decisions.json";
/** The bound quantum-os already enforces for one decision post (encoded UTF-8 bytes). */
export const MAX_DECISION_BYTES = 12_000;

const HEX64 = /^[a-f0-9]{64}$/;
const URI = /^rho:id:[a-z0-9]+$/;
const REV = /^1111[1-9A-HJ-NP-Za-km-z]{20,64}$/;

export interface DecisionPin {
  schema: typeof DECISION_PIN_SCHEMA;
  network: "playground";
  endpoint: string;
  networkId: string;
  shardId: string;
  /** Genesis of the chain the contract was installed on. A reset changes it. */
  genesisBlockHash: string;
  /** Registry URI of the shared Channel/2 contract on that chain. */
  channels: string;
  /** REV address that installed it (owns only the contract's admin facet). */
  installedBy: string;
  /** Deploy id (signature) of the install, for audit. */
  installDeploy: string;
  installedAt: string;
}

export class DecisionError extends Error {}

/** Validate an untrusted pin (fetched JSON). Throws on any unexpected shape. */
export function parseDecisionPin(v: unknown, endpoint = PLAYGROUND): DecisionPin {
  const p = v as Record<string, unknown>;
  const ok = !!p && typeof p === "object" && !Array.isArray(p) &&
    p.schema === DECISION_PIN_SCHEMA && p.network === "playground" &&
    p.endpoint === endpoint && typeof p.networkId === "string" && p.networkId.length > 0 &&
    typeof p.shardId === "string" && p.shardId.startsWith("/") &&
    typeof p.genesisBlockHash === "string" && HEX64.test(p.genesisBlockHash) &&
    typeof p.channels === "string" && URI.test(p.channels) &&
    typeof p.installedBy === "string" && REV.test(p.installedBy) &&
    typeof p.installDeploy === "string" && /^[a-f0-9]{16,200}$/.test(p.installDeploy) &&
    typeof p.installedAt === "string" && !Number.isNaN(Date.parse(p.installedAt));
  if (!ok) throw new DecisionError("Not a valid Playground decision pin");
  return p as unknown as DecisionPin;
}

/** Fetch and validate the published pin. */
export async function fetchDecisionPin(url = DECISION_PIN_URL): Promise<DecisionPin> {
  const r = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new DecisionError(`Decision pin HTTP ${r.status}`);
  return parseDecisionPin(await r.json());
}

/** `qos-decision-<key>`: the channel name rgov-core's publish program requires. */
export function decisionChannelName(key: string): string {
  if (!HEX64.test(key)) throw new DecisionError("A decision key is 64 lowercase hex characters");
  return `qos-decision-${key}`;
}

export const decisionId = (publisher: string, key: string) => core.channelIdOf(publisher, decisionChannelName(key));

export type PinCheck =
  | { ok: true; height: number }
  | { ok: false; reason: "unreachable" | "wrong-network" | "reset" | "no-contract"; detail: string };

/**
 * Is this pin usable against the live node right now? Read-only: status, genesis, and one
 * free `info` read on a channel that cannot exist (the contract must answer "no such channel").
 */
export async function checkDecisionPin(pin: DecisionPin, node = new RNode(pin.endpoint)): Promise<PinCheck> {
  let status;
  try { status = await node.status(); } catch (e) { return { ok: false, reason: "unreachable", detail: String((e as Error).message ?? e) }; }
  if (status.networkId !== pin.networkId || status.shardId !== pin.shardId)
    return { ok: false, reason: "wrong-network", detail: `${status.networkId} ${status.shardId}` };
  const genesis = await node.genesis();
  if (!genesis) return { ok: false, reason: "unreachable", detail: "genesis unavailable" };
  if (genesis.toLowerCase() !== pin.genesisBlockHash)
    return { ok: false, reason: "reset", detail: `live genesis ${genesis}` };
  try {
    const probe = core.channelIdOf(pin.installedBy, decisionChannelName("0".repeat(64)));
    const v = first(await node.explore(core.channelInfoProgram(pin.channels, probe)));
    if (!Array.isArray(v) || v[0] !== "gov-error" || v[1] !== "no such channel")
      return { ok: false, reason: "no-contract", detail: JSON.stringify(v).slice(0, 200) };
  } catch (e) {
    return { ok: false, reason: "unreachable", detail: String((e as Error).message ?? e) };
  }
  return { ok: true, height: status.latestBlockNumber ?? 0 };
}

/**
 * Install one shared Channel/2 contract and return the pin that names it.
 * Costs one deploy (~400k phlo). The key only gains the contract's admin facet;
 * every channel in it is still owned by whoever opened it.
 */
/** Public, non-secret metadata persisted before the signed install POST. */
export type InstallReceipt = Omit<DecisionPin, "channels">;

export function parseInstallReceipt(v: unknown, endpoint = PLAYGROUND): InstallReceipt {
  const p = parseDecisionPin({ ...(v as object), channels: "rho:id:pending" }, endpoint);
  return { schema: p.schema, network: p.network, endpoint: p.endpoint, networkId: p.networkId,
    shardId: p.shardId, genesisBlockHash: p.genesisBlockHash, installedBy: p.installedBy,
    installDeploy: p.installDeploy, installedAt: p.installedAt };
}

function installedPin(receipt: InstallReceipt, v: RhoValue[]): DecisionPin {
  let uri = "";
  const visit = (x: RhoValue): void => {
    if (!Array.isArray(x)) return;
    if (x[0] === "installed" && x[1] === "Channel" && typeof x[2] === "string") uri = x[2];
    else x.forEach(visit);
  };
  v.forEach(visit);
  if (!URI.test(uri)) throw new DecisionError(`Install landed without a Channel URI: ${JSON.stringify(v).slice(0, 200)}`);
  return parseDecisionPin({ ...receipt, channels: uri }, receipt.endpoint);
}

export async function assertDecisionIdentity(receipt: InstallReceipt, node = new RNode(receipt.endpoint, receipt.genesisBlockHash)): Promise<void> {
  const status = await node.status();
  const genesis = (await node.genesis())?.toLowerCase();
  if (status.networkId !== receipt.networkId || status.shardId !== receipt.shardId ||
      genesis !== receipt.genesisBlockHash)
    throw new DecisionError("Pending decision receipt belongs to another or unverifiable chain; do not resubmit it");
}

/** The exact program an install signs; an earlier install is recognised by it. */
export const decisionInstallTerm = () => `new return in {
${core.installChannelProgram()}
}`;

/** An install already on the chain, as a receipt `resumeDecisionRegistry` can finish. */
export interface FoundInstall { receipt: InstallReceipt; block: number; errored: boolean; stage: string }

export interface ChainSurvey {
  tip: number;
  /** Height of the last finalized block, or null when the node does not say. */
  finalized: number | null;
  autopropose: boolean | null;
  proposeOnDeploy: boolean | null;
  genesis: string;
  installs: FoundInstall[];
}

/**
 * Read-only look at a chain: can it finalize a write right now, and does it already hold
 * a Channel/2 install made by this exact program? Reads blocks `from`..tip, newest installs first.
 */
export async function surveyDecisionChain(endpoint = PLAYGROUND, from = 1): Promise<ChainSurvey> {
  const base = endpoint.replace(/\/+$/, "");
  const get = async (path: string) => {
    const r = await fetch(base + path, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new DecisionError(`${path}: HTTP ${r.status}`);
    return r.json();
  };
  const status = await get("/api/status");
  const zero = await get("/api/blocks/0/0");
  const genesis = String(zero?.[0]?.blockHash ?? "").toLowerCase();
  if (!HEX64.test(genesis)) throw new DecisionError("The node did not report its genesis");
  const tip = Number(status.latestBlockNumber ?? 0);
  const last = await get("/api/last-finalized-block").catch(() => null);
  const finalized = last?.blockInfo?.blockNumber ?? null;
  const term = decisionInstallTerm();
  const installs: FoundInstall[] = [];
  const STEP = 40; // under the node's block-range limit
  for (let lo = Math.max(1, from); lo <= tip; lo += STEP) {
    const rows = await get(`/api/blocks/${lo}/${Math.min(tip, lo + STEP - 1)}`) as { blockHash: string; blockNumber: number; deployCount: number }[];
    for (const row of rows.filter((b) => b.deployCount > 0)) {
      const { deploys } = await get(`/api/block/${row.blockHash}`) as { deploys: { term: string; sig: string; deployer: string; timestamp: number; errored: boolean }[] };
      for (const d of deploys.filter((x) => x.term === term)) {
        const s = await get(`/api/v1/deploy-settlement/${d.sig}`).catch(() => null);
        installs.push({
          block: row.blockNumber, errored: d.errored, stage: String(s?.stage ?? "unknown"),
          receipt: parseInstallReceipt({
            schema: DECISION_PIN_SCHEMA, network: "playground", endpoint: base, networkId: status.networkId,
            shardId: status.shardId, genesisBlockHash: genesis, installedBy: revAddressOfPublicKey(d.deployer),
            installDeploy: d.sig, installedAt: new Date(d.timestamp).toISOString(),
          }, base),
        });
      }
    }
  }
  return { tip, finalized, autopropose: status.autopropose ?? null, proposeOnDeploy: status.proposeOnDeploy ?? null,
    genesis, installs: installs.sort((a, b) => b.block - a.block) };
}

/** Recover only the original finalized execution, with no signing key or new POST. */
export async function resumeDecisionRegistry(receipt: InstallReceipt, onTick?: (s: string) => void,
    node = new RNode(receipt.endpoint, receipt.genesisBlockHash)): Promise<DecisionPin> {
  await assertDecisionIdentity(receipt, node);
  const result = await node.outcome(receipt.installDeploy, { onTick });
  await assertDecisionIdentity(receipt, node);
  return installedPin(receipt, result);
}

export async function installDecisionRegistry(key: string, endpoint = PLAYGROUND,
    onTick?: (s: string) => void, onSubmitted?: (receipt: InstallReceipt) => void,
    approvedGenesis?: string): Promise<DecisionPin> {
  const probe = new RNode(endpoint);
  const status = await probe.status();
  const genesis = (await probe.genesis())?.toLowerCase();
  if (!genesis || !HEX64.test(genesis)) throw new DecisionError("The node did not report its genesis");
  if (approvedGenesis && (genesis !== approvedGenesis || status.networkId !== PLAYGROUND_PROFILE.networkId ||
      status.shardId !== PLAYGROUND_PROFILE.shardId))
    throw new DecisionError("Cannot verify the approved Playground identity; do not install");
  const node = new RNode(endpoint, genesis);
  let receipt: InstallReceipt | undefined;
  const v = await node.deploy(decisionInstallTerm(), key, {
    phloLimit: 1_000_000, onTick, onSubmitted: (sig, signedGenesis) => {
      if (signedGenesis !== genesis) throw new DecisionError("Install signer changed genesis");
      receipt = parseInstallReceipt({
        schema: DECISION_PIN_SCHEMA, network: "playground", endpoint, networkId: status.networkId ?? "",
        shardId: status.shardId ?? "", genesisBlockHash: genesis, installedBy: revAddressOf(key),
        installDeploy: sig, installedAt: new Date().toISOString(),
      }, endpoint);
      onSubmitted?.(receipt);
    },
  });
  if (!receipt) throw new DecisionError("No signed install receipt was made");
  return installedPin(receipt, v);
}

/**
 * Publish a decision record: open `qos-decision-<key>`, post `text` once, close it — one deploy.
 * An existing channel refuses, so the same key can never be published twice.
 */
export async function publishDecision(pin: DecisionPin, key: string, decisionKey: string, text: string,
  opts: { onTick?: (s: string) => void; onSubmitted?: (sig: string) => void; phloLimit?: number } = {}): Promise<{ id: string; deploy: string }> {
  if (new TextEncoder().encode(core.channelText.encode(text)).length > MAX_DECISION_BYTES)
    throw new DecisionError(`Decision record is over ${MAX_DECISION_BYTES} bytes; publish its hash instead`);
  const check = await checkDecisionPin(pin);
  if (!check.ok) throw new DecisionError(`Decision pin unusable (${check.reason}): ${check.detail}`);
  const node = new RNode(pin.endpoint, pin.genesisBlockHash);
  const term = core.channelPublishDecisionProgram(pin.channels, decisionChannelName(decisionKey), text);
  let deploy = "";
  const v = await node.deploy(term, key, {
    phloLimit: opts.phloLimit ?? 1_000_000, onTick: opts.onTick,
    onSubmitted: (sig) => { deploy = sig; opts.onSubmitted?.(sig); },
  });
  const id = decisionId(revAddressOf(key), decisionKey);
  const ok = v.some((x) => Array.isArray(x) && x[0] === "decision-recorded" && x[1] === id && x[2] === 1);
  if (!ok) throw new NodeError(`Decision not recorded: ${JSON.stringify(v).slice(0, 300)}`);
  return { id, deploy };
}

export interface DecisionRecord { id: string; owner: string; closed: boolean; by: string; text: string }

/** Read a decision record back — free, unsigned, from the latest finalized state. */
export async function readDecision(pin: DecisionPin, id: string, node = new RNode(pin.endpoint, pin.genesisBlockHash)): Promise<DecisionRecord | null> {
  const info = first(await node.explore(core.channelInfoProgram(pin.channels, id)));
  if (Array.isArray(info) && info[0] === "gov-error" && info[1] === "no such channel") return null;
  const m = Array.isArray(info) && info[0] === "info" ? info[1] as Record<string, RhoValue> : null;
  if (!m || m.id !== id || typeof m.owner !== "string") throw new DecisionError(`Unexpected info answer: ${JSON.stringify(info).slice(0, 200)}`);
  const posts = first(await node.explore(core.channelPostsProgram(pin.channels, id, 0, 2)));
  const list = Array.isArray(posts) && posts[0] === "posts" && Array.isArray(posts[2]) ? posts[2] as Record<string, RhoValue>[] : null;
  if (!list || list.length !== 1 || typeof list[0]?.text !== "string")
    throw new DecisionError(`A decision channel holds exactly one post: ${JSON.stringify(posts).slice(0, 200)}`);
  return { id, owner: m.owner, closed: m.closed === true, by: String(list[0].by), text: core.channelText.decode(list[0].text) };
}

function first(values: RhoValue[]): RhoValue {
  return values.length === 1 ? values[0] : values;
}
