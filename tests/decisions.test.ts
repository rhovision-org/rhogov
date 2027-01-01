// Offline checks for Playground decision records (src/chain/decisions.ts).
// The live install/publish/read path runs in the playground-decisions workflow.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DECISION_PIN_SCHEMA, PLAYGROUND, checkDecisionPin, decisionChannelName, decisionId,
  parseDecisionPin, readDecision, type DecisionPin,
} from "../src/chain/decisions";
import * as core from "../src/chain/rgov-core.js";
import type { RNode } from "../src/chain/node";

const G = "04627886594c5fd5a213ef7d0caa6ec85801b32ef24b7be2e9162080d6c82cbe";
const pin: DecisionPin = {
  schema: DECISION_PIN_SCHEMA, network: "playground", endpoint: PLAYGROUND, networkId: "playground",
  shardId: "/playground", genesisBlockHash: G, channels: "rho:id:abc123xyz",
  installedBy: "1111AtahZeefej4tvVR6ti9TJtv8yxLebvyDfxNeKaq6U9MhHk7NB", installDeploy: "3045".padEnd(140, "a"),
  installedAt: "2026-12-20T20:00:00.000Z",
};
const KEY = "ab".repeat(32);

/** A node that answers explore() from a queue and reports fixed status/genesis. */
function fakeNode(answers: unknown[], status = { networkId: "playground", shardId: "/playground", latestBlockNumber: 12 }, genesis = G) {
  const terms: string[] = [];
  return {
    terms,
    node: {
      status: async () => status,
      genesis: async () => genesis,
      explore: async (t: string) => { terms.push(t); return [answers.shift()]; },
    } as unknown as RNode,
  };
}

test("pin: accepts the published shape and refuses anything else", () => {
  assert.deepEqual(parseDecisionPin(JSON.parse(JSON.stringify(pin))), pin);
  for (const bad of [
    { ...pin, endpoint: "https://evil.example" }, { ...pin, channels: "rho:id:" },
    { ...pin, genesisBlockHash: G.toUpperCase() }, { ...pin, schema: "x" }, { ...pin, installedBy: "0x12" },
    null, [], "pin",
  ]) assert.throws(() => parseDecisionPin(bad));
  assert.doesNotThrow(() => parseDecisionPin({ ...pin, endpoint: "http://127.0.0.1:40403" }, "http://127.0.0.1:40403"));
});

test("naming: a decision is <publisher>/qos-decision-<64 hex>", () => {
  assert.equal(decisionChannelName(KEY), `qos-decision-${KEY}`);
  assert.equal(decisionId("1111x", KEY), `1111x/qos-decision-${KEY}`);
  assert.throws(() => decisionChannelName("ABC"));
  const term = core.channelPublishDecisionProgram(pin.channels, decisionChannelName(KEY), '{"q":"ok"}');
  assert.match(term, /rho:id:abc123xyz/);
  assert.match(term, /"decision-recorded"/);
});

test("check: live contract on the pinned genesis is ok", async () => {
  const { node, terms } = fakeNode([["gov-error", "no such channel", "x"]]);
  assert.deepEqual(await checkDecisionPin(pin, node), { ok: true, height: 12 });
  assert.match(terms[0], /rho:id:abc123xyz/);
});

test("check: a reset or a missing contract is reported, not trusted", async () => {
  assert.equal((await checkDecisionPin(pin, fakeNode([], undefined, "11".repeat(32)).node) as { reason: string }).reason, "reset");
  assert.equal((await checkDecisionPin(pin, fakeNode([["gov-error", "no facet", "self"]]).node) as { reason: string }).reason, "no-contract");
  assert.equal((await checkDecisionPin(pin, fakeNode([], { networkId: "testnet", shardId: "/testnet", latestBlockNumber: 1 }).node) as { reason: string }).reason, "wrong-network");
});

test("read: one closed post comes back decoded; absence is null", async () => {
  const id = decisionId(pin.installedBy, KEY);
  const text = 'decision "with quotes" ✓';
  const { node } = fakeNode([
    ["info", { id, owner: pin.installedBy, name: decisionChannelName(KEY), policy: "open", closed: true, seq: 1, kept: 1 }],
    ["posts", id, [{ seq: 1, by: pin.installedBy, text: core.channelText.encode(text) }], 1, true, 1],
  ]);
  assert.deepEqual(await readDecision(pin, id, node), { id, owner: pin.installedBy, closed: true, by: pin.installedBy, text });
  assert.equal(await readDecision(pin, id, fakeNode([["gov-error", "no such channel", id]]).node), null);
  await assert.rejects(readDecision(pin, id, fakeNode([
    ["info", { id, owner: pin.installedBy }], ["posts", id, [], null, false, 0],
  ]).node));
});

// Isolated receipt state-machine regressions. No real node or HTTP call.
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DecisionJournal } from "../scripts/decision-receipt";
import { ensure, finalityNudger } from "../scripts/playground-decisions";
import { decisionInstallTerm, resumeDecisionRegistry, surveyDecisionChain } from "../src/chain/decisions";
import { publicKeyOf, revAddressOf } from "../src/chain/keys";

test("missing genesis and transient read failure are not evidence of reset or absent contract", async () => {
  const unavailable = fakeNode([], undefined, "");
  assert.equal((await checkDecisionPin(pin, unavailable.node) as {reason: string}).reason, "unreachable");
  const failed = fakeNode([]);
  failed.node.explore = async () => { throw new Error("temporary read failure"); };
  assert.equal((await checkDecisionPin(pin, failed.node) as {reason: string}).reason, "unreachable");
});

test("resume reads exact original signature and refuses changed genesis before polling", async () => {
  const {channels: _channels, ...receipt} = pin;
  let calls = 0;
  const node = { status: async () => ({networkId:"playground",shardId:"/playground"}), genesis: async () => G,
    outcome: async (sig: string) => { calls++; assert.equal(sig, pin.installDeploy); return [["installed","Channel",pin.channels]]; } } as unknown as RNode;
  assert.deepEqual(await resumeDecisionRegistry(receipt, undefined, node), pin);
  node.genesis = async () => "11".repeat(32);
  await assert.rejects(resumeDecisionRegistry(receipt, undefined, node), /another or unverifiable chain/);
  assert.equal(calls, 1);
});

test("journal survives interruption and recovery without duplicate signed writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-journal-"));
  try {
    const pinPath = join(dir,"pin.json");
    const path = join(dir,"pending.json");
    const journal = new DecisionJournal(path, PLAYGROUND);
    const { channels: _channels, ...receipt } = pin;
    let installPosts = 0, smokePosts = 0, resumed = 0, checked = 0, funded = 0, admissionChecks = 0;
    let smokeId = "", smokeText = "", publisher = "";
    let settle = false, readBack = false;
    const signature = "3044".padEnd(140,"b");
    const io: Parameters<typeof ensure>[3] = {
      nudge: async () => { throw new Error("not expected"); },
      admitFresh: async () => { admissionChecks++; return G; },
      check: async () => { checked++; return 2; },
      fund: async () => { funded++; },
      newKey: () => KEY,
      install: async (_key, _url, tick, capture) => {
        capture!(receipt); assert.equal(journal.read()?.stage, "install");
        installPosts++; tick!("submitted"); throw new Error("lost response or unknown finality");
      },
      resume: async (saved) => {
        resumed++; assert.deepEqual(saved, receipt);
        if (!settle) throw new Error("terminal rejection or still unknown");
        return pin;
      },
      identity: async () => {},
      publish: async (_pin, key, smokeKey, text, opts) => {
        publisher = revAddressOf(key); smokeId = decisionId(publisher, smokeKey); smokeText = text;
        opts!.onSubmitted!(signature); assert.equal(journal.read()?.stage, "smoke");
        smokePosts++; opts!.onTick!("submitted"); throw new Error("smoke interrupted");
      },
      outcome: async (_url, _genesis, sig) => { assert.equal(sig, signature); return [["decision-recorded",smokeId,1]]; },
      read: async () => {
        if (!readBack) throw new Error("read-back interrupted");
        return { id: smokeId, owner: publisher, by: publisher, text: smokeText, closed: true };
      },
    };
    await assert.rejects(ensure(journal, PLAYGROUND, pinPath, io), /lost response/);
    assert.equal((journal.read() as {admission: string}).admission, "acknowledged");
    assert.equal(existsSync(pinPath), false);
    await assert.rejects(ensure(new DecisionJournal(path,PLAYGROUND), PLAYGROUND,pinPath,io), /terminal rejection/);
    assert.equal(installPosts,1); assert.equal(funded,1);
    settle = true;
    await assert.rejects(ensure(journal, PLAYGROUND, pinPath, io), /smoke interrupted/);
    assert.equal(journal.read()?.stage,"smoke");
    await assert.rejects(ensure(journal, PLAYGROUND, pinPath,io), /read-back interrupted/);
    readBack = true;
    assert.equal(await ensure(journal, PLAYGROUND, pinPath,io),0);
    assert.deepEqual(JSON.parse(readFileSync(pinPath,"utf8")),pin);
    assert.equal(journal.read(),null);
    assert.deepEqual([installPosts,smokePosts,resumed,checked,funded,admissionChecks],[1,1,2,1,2,2]);
    await journal.locked(async () => { await assert.rejects(journal.locked(async () => {}), /EEXIST/); });
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("signed-before-send ambiguity and malformed journal both fail closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-unknown-"));
  try {
    const path = join(dir,"pending.json"), pinPath = join(dir,"pin.json");
    const journal = new DecisionJournal(path, PLAYGROUND);
    const { channels: _channels, ...receipt } = pin;
    let calls = 0;
    const io: Parameters<typeof ensure>[3] = {
      nudge: async () => { throw new Error("not expected"); },
      admitFresh: async () => G,
      check: async () => 2, fund: async () => {}, newKey: () => KEY,
      install: async (_key, _url, _tick, capture) => {
        calls++; capture!(receipt); throw new Error("interrupted before admission known");
      },
      resume: async () => { throw new Error("settlement unknown"); },
      identity: async () => { throw new Error("not expected"); },
      publish: async () => { throw new Error("not expected"); },
      read: async () => { throw new Error("not expected"); },
      outcome: async () => { throw new Error("not expected"); },
    };
    await assert.rejects(ensure(journal, PLAYGROUND, pinPath, io), /interrupted/);
    assert.equal((journal.read() as {admission: string}).admission, "unknown");
    await assert.rejects(ensure(journal, PLAYGROUND, pinPath, io), /settlement unknown/);
    await assert.rejects(ensure(new DecisionJournal(path,"https://other.invalid"),"https://other.invalid",pinPath,io), /valid Playground decision pin/);
    assert.equal(calls,1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("journal write failure stops before signed install POST", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-write-failure-"));
  try {
    const journal = new DecisionJournal(join(dir,"pending.json"), PLAYGROUND);
    journal.write = () => { throw new Error("disk write failed"); };
    const { channels: _channels, ...receipt } = pin;
    let posts = 0;
    const io: Parameters<typeof ensure>[3] = {
      nudge: async () => { throw new Error("not expected"); },
      admitFresh: async () => G,
      check: async () => 2, fund: async () => {}, newKey: () => KEY,
      install: async (_key, _url, _tick, capture) => { capture!(receipt); posts++; return pin; },
      resume: async () => { throw new Error("not expected"); },
      identity: async () => {}, publish: async () => { throw new Error("not expected"); },
      read: async () => { throw new Error("not expected"); },
      outcome: async () => { throw new Error("not expected"); },
    };
    await assert.rejects(ensure(journal, PLAYGROUND, join(dir,"pin.json"), io), /disk write failed/);
    assert.equal(posts,0);
    assert.equal(journal.read(),null);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

// Public operator admission runs before funding or a new signed install. All
// routes are intercepted: a failed baseline must not send a real POST.
test("fresh public operator refuses wrong chain, missing genesis or contradictory topology before any POST", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-admission-"));
  const realFetch = globalThis.fetch;
  try {
    const legacy = "edd277849ea96848f983d854fa8eb92d942fda2e6b9d4937d4827da423a9f8d9";
    const goodStatus = { networkId: "playground", shardId: "/playground", version: {node: "rholo node 0.1.0 (c3e15ee8785fcab69e6ff3b84043e1ad5c3d54e1)"} };
    const goodTopology = { primaryShard: "/playground", shards: [{shardId: "/playground", genesisHash: G}] };
    const goodZero = [{blockNumber: 0, blockHash: G}];
    for (const [name,status,topology,zero] of [
      ["wrong network", {...goodStatus,networkId:"testnet"},goodTopology,goodZero],
      ["wrong shard", {...goodStatus,shardId:"/testnet"},goodTopology,goodZero],
      ["legacy", {...goodStatus,version:{node:"rholo node 0.1.0 (a5259969a7c5673ccdfc5dad97981d0a3607fcf0)"}},goodTopology,goodZero],
      ["wrong topology",goodStatus,{...goodTopology,shards:[{shardId:"/playground",genesisHash:legacy}]},goodZero],
      ["missing topology",goodStatus,{primaryShard:"/playground",shards:[]},goodZero],
      ["wrong block zero",goodStatus,goodTopology,[{blockNumber:0,blockHash:legacy}]],
      ["missing block zero",goodStatus,goodTopology,[]],
    ] as const) {
      const posts:string[] = [];
      globalThis.fetch = (async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin,PLAYGROUND);
        if (init?.method === "POST") { posts.push(url.pathname); throw new Error("mock POST blocked"); }
        const value = url.pathname === "/api/status" ? status : url.pathname === "/api/v1/shards" ? topology
          : url.pathname === "/api/blocks/0/0" ? zero : null;
        return new Response(JSON.stringify(value),{status:value === null ? 404 : 200});
      }) as typeof fetch;
      const journal = new DecisionJournal(join(dir,"pending.json"),PLAYGROUND);
      await assert.rejects(ensure(journal,PLAYGROUND,join(dir,"pin.json")),/approved Playground identity/,name);
      assert.deepEqual(posts,[],name);
      assert.equal(journal.read(),null,name);
    }
  } finally { globalThis.fetch=realFetch; rmSync(dir,{recursive:true,force:true}); }
});

test("current Playground profile admits the explicit D1 signature; loopback keeps dynamic identity", async () => {
  const { assertFreshDecisionAdmission } = await import("../src/chain/decisions");
  const { RNode: RuntimeNode } = await import("../src/chain/node");
  const { signDeployData, signLegacyDeployData } = await import("../src/chain/keys");
  const realFetch = globalThis.fetch;
  const events:string[]=[];
  try {
    globalThis.fetch = (async (input,init) => {
      const url = new URL(String(input));
      assert.equal(url.origin,PLAYGROUND);
      events.push(url.pathname);
      if (url.pathname === "/api/deploy") {
        assert.ok(events.includes("receipt"),"receipt must precede POST");
        const {data,deployer,signature} = JSON.parse(String(init?.body));
        assert.equal(data.shardId,"/playground");
        assert.deepEqual({deployer,signature},signDeployData(data,KEY,G));
        assert.notEqual(signature,signLegacyDeployData(data,KEY).signature);
        return new Response(JSON.stringify("Success!"));
      }
      const result = url.pathname === "/api/status" ? {networkId:"playground",shardId:"/playground",latestBlockNumber:700,minPhloPrice:1,version:{node:"rholo node 0.1.0 (c3e15ee8785fcab69e6ff3b84043e1ad5c3d54e1)"}}
       : url.pathname === "/api/v1/shards" ? {primaryShard:"/playground",shards:[{shardId:"/playground",genesisHash:G}]}
       : url.pathname === "/api/blocks/0/0" ? [{blockNumber:0,blockHash:G}]
       : url.pathname === "/api/blocks/1" ? [{blockNumber:700,blockHash:"aa".repeat(32)}]
       : url.pathname === "/api/explore-deploy-by-block-hash" ? {expr:[{ExprInt:{data:2_000_000}}]}
       : null;
      assert.ok(result,"unexpected mock route: "+url.pathname);
      return new Response(JSON.stringify(result));
    }) as typeof fetch;
    assert.equal(await assertFreshDecisionAdmission("http://127.0.0.1:40403"),undefined);
    assert.equal(events.length,0);
    await assert.rejects(assertFreshDecisionAdmission("https://different.invalid"),/approved Playground identity/);
    assert.equal(events.length,0);
    const admitted = await assertFreshDecisionAdmission(PLAYGROUND);
    assert.equal(admitted,G);
    assert.deepEqual([...events],["/api/status","/api/v1/shards","/api/blocks/0/0"]);
    await new RuntimeNode(PLAYGROUND,admitted).submit("Nil",KEY,1_000_000,(_sig,genesis)=>{
      assert.equal(genesis,G); events.push("receipt");
    });
    assert.equal(events.filter(x=>x==="/api/deploy").length,1);
  } finally {globalThis.fetch=realFetch;}
});

test("nudger waits one interval, only acts on an included-but-unfinal write, and stops at its limit", async () => {
  let t = 1_000, sent = 0;
  const nudge = finalityNudger(async () => { sent++; }, { everyMs: 10, max: 2, now: () => t });
  const settle = () => new Promise((r) => setImmediate(r));
  nudge("waiting"); t += 50; nudge("waiting"); await settle(); assert.equal(sent, 0);
  nudge("finalizing"); await settle(); assert.equal(sent, 0);
  for (let i = 0; i < 5; i++) { t += 10; nudge("finalizing"); await settle(); }
  assert.equal(sent, 2);
});

test("a quiet chain finalizes an interrupted install after nudges, from one funded key and no new install", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-nudge-"));
  const realNow = Date.now;
  try {
    const pinPath = join(dir, "pin.json"), journal = new DecisionJournal(join(dir, "pending.json"), PLAYGROUND);
    const { channels: _channels, ...receipt } = pin;
    journal.write({ stage: "install", receipt, admission: "acknowledged" });
    let funded = 0, nudges = 0, smoke = { id: "", text: "" }, skew = 0;
    Date.now = () => realNow() + skew;
    const publisher = revAddressOf(KEY), signature = "3044".padEnd(140, "c");
    assert.equal(await ensure(journal, PLAYGROUND, pinPath, {
      nudge: async (_url, genesis, key) => { assert.equal(genesis, G); assert.equal(key, KEY); nudges++; },
      admitFresh: async () => { throw new Error("not expected"); }, check: async () => { throw new Error("not expected"); },
      install: async () => { throw new Error("must not install again"); },
      fund: async () => { funded++; }, newKey: () => KEY, identity: async () => {},
      resume: async (_saved, tick) => {
        while (nudges < 2) { tick!("finalizing"); skew += 30_000; await new Promise((r) => setImmediate(r)); }
        return pin;
      },
      publish: async (_pin, key, smokeKey, text, opts) => {
        smoke = { id: decisionId(revAddressOf(key), smokeKey), text };
        opts!.onSubmitted!(signature); return { id: smoke.id, deploy: signature };
      },
      outcome: async () => [["decision-recorded", smoke.id, 1]],
      read: async () => ({ id: smoke.id, owner: publisher, by: publisher, text: smoke.text, closed: true }),
    }), 0);
    assert.deepEqual([funded, nudges], [1, 2]);
    assert.deepEqual(JSON.parse(readFileSync(pinPath, "utf8")), pin);
  } finally { Date.now = realNow; rmSync(dir, { recursive: true, force: true }); }
});

test("survey is read-only, reports lagging finality, and finds only installs of the exact program", async () => {
  const realFetch = globalThis.fetch;
  try {
    const sig = "3045".padEnd(140, "d"), at = Date.parse("2026-12-31T07:00:00.000Z");
    const deploy = (term: string, s: string) => ({ term, sig: s, deployer: publicKeyOf(KEY), timestamp: at, errored: false });
    globalThis.fetch = (async (input, init) => {
      assert.equal(init?.method ?? "GET", "GET");
      const path = new URL(String(input)).pathname;
      const row = path === "/api/status" ? { networkId: "playground", shardId: "/playground", latestBlockNumber: 45, autopropose: false, proposeOnDeploy: true }
        : path === "/api/blocks/0/0" ? [{ blockNumber: 0, blockHash: G }]
        : path === "/api/last-finalized-block" ? { blockInfo: { blockNumber: 44 } }
        : path === "/api/blocks/1/40" ? [{ blockHash: "a1", blockNumber: 7, deployCount: 0 }]
        : path === "/api/blocks/41/45" ? [{ blockHash: "b2", blockNumber: 45, deployCount: 2 }]
        : path === "/api/block/b2" ? { deploys: [deploy(decisionInstallTerm() + " ", "ff"), deploy(decisionInstallTerm(), sig)] }
        : path === `/api/v1/deploy-settlement/${sig}` ? { stage: "includedUnfinalized" } : null;
      assert.ok(row, "unexpected route " + path);
      return new Response(JSON.stringify(row));
    }) as typeof fetch;
    const s = await surveyDecisionChain(PLAYGROUND);
    assert.deepEqual([s.tip, s.finalized, s.autopropose, s.proposeOnDeploy], [45, 44, false, true]);
    assert.equal(s.installs.length, 1);
    assert.deepEqual(s.installs[0], { block: 45, errored: false, stage: "includedUnfinalized", receipt: {
      schema: DECISION_PIN_SCHEMA, network: "playground", endpoint: PLAYGROUND, networkId: "playground", shardId: "/playground",
      genesisBlockHash: G, installedBy: revAddressOf(KEY), installDeploy: sig, installedAt: "2026-12-31T07:00:00.000Z" } });
  } finally { globalThis.fetch = realFetch; }
});
