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
import { ensure } from "../scripts/playground-decisions";
import { resumeDecisionRegistry } from "../src/chain/decisions";
import { revAddressOf } from "../src/chain/keys";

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
    let installPosts = 0, smokePosts = 0, resumed = 0, checked = 0, funded = 0;
    let smokeId = "", smokeText = "", publisher = "";
    let settle = false, readBack = false;
    const signature = "3044".padEnd(140,"b");
    const io: Parameters<typeof ensure>[3] = {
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
    assert.deepEqual([installPosts,smokePosts,resumed,checked,funded],[1,1,2,1,2]);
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
