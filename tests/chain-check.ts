// chain-check.ts — drive the Gov API the UI uses against a live rholo node.
//
//   npx tsx tests/chain-check.ts [--node http://127.0.0.1:40403]
//
// Needs funded keys: by default the throwaway dev keys from quantum-os
// scripts/localnet/pk.txt, which its wallet.txt funds at genesis. Never use them
// on a network that holds value.
import { Gov, POLLS_GID, makeId, type Community } from "../src/chain/gov";
import { RNode } from "../src/chain/node";
import * as core from "../src/chain/rgov-core.js";
import { revAddressOf } from "../src/chain/keys";
import { localnetExploreQueue, queuedExploreFetch } from "./localnet-explore";

const arg = (f: string, d: string) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : d; };
const NODE = arg("--node", "http://127.0.0.1:40403");
const explore = localnetExploreQueue(NODE);
if (explore) globalThis.fetch = queuedExploreFetch(explore, globalThis.fetch);
const KEYS = {
  alice: "0b60b3ffcc43a607e037c3da3c1ed366261d742288abdf92d53cf80b9e3cf98f",
  bob: "13487106542b1c1472c4af4bf29031ecbad42464a82e38b6f0e18a09bbf54f12",
  carol: "babf57fd43a2c5b46596fa24f20e7f4b7892f66c5d0413f146cac2b9ce9ea902",
  dave: "7707a3e05728428b7a2f4464169eeb3436ea5eda112a4c4a97685d2651bf9895",
};
const A = revAddressOf(KEYS.alice), B = revAddressOf(KEYS.bob), C = revAddressOf(KEYS.carol), D = revAddressOf(KEYS.dave);
let pass = 0, fail = 0;
const ok = (label: string, cond: boolean, detail?: unknown) => {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "ok  " : "FAIL"} ${label}${detail !== undefined ? `  ${JSON.stringify(detail).slice(0, 220)}` : ""}`);
};
const expectErr = async (label: string, p: Promise<unknown>, re: RegExp) => {
  try { await p; ok(label, false, "no error"); } catch (e) { ok(label, re.test((e as Error).message), (e as Error).message); }
};

const t0 = Date.now();
const genesis = await new RNode(NODE).genesis();
if (!genesis) throw new Error("The test node has no block-zero genesis.");
const uris = await Gov.install(NODE, KEYS.alice, (s) => process.stdout.write(`\r${s}                    `), { genesis });
console.log();
ok("install three contracts", /^rho:id:/.test(uris.inbox) && /^rho:id:/.test(uris.group) && /^rho:id:/.test(uris.issue), uris);
const c: Community = { name: "test", node: NODE, chain: genesis, ...uris };
const as = (k: keyof typeof KEYS) => new Gov(c, () => KEYS[k]);
const alice = as("alice"), bob = as("bob"), carol = as("carol"), dave = as("dave");

const gid = makeId("Garden club");
await alice.createGroup(gid, "Garden club", "open");
let g = await alice.group(gid);
ok("alice creates a group and is its admin", !!g && g.admins.includes(A) && g.members.length === 1, g);
ok("group is listed", (await bob.groupIds()).includes(gid));

await Promise.all([bob.join(gid, "Bob"), carol.join(gid, "Carol")]);
g = await alice.group(gid);
ok("bob and carol join an open group", g!.members.length === 3, g!.members);

const inv = makeId("Inner");
await alice.createGroup(inv, "Inner circle", "invite");
await expectErr("uninvited join is refused", bob.join(inv, "Bob"), /invite-only/);
await alice.invite(inv, B);
await bob.join(inv, "Bob");
ok("invited bob can join", (await bob.group(inv))!.members.some((m) => m.addr === B));
await expectErr("non-admin can't set a role", bob.setRole(gid, C, "admin"), /admin/);
ok("a fresh install runs Group/4 + Issue/4", await alice.hasV4Contracts());
await alice.invite(inv, C);
await expectErr("a non-admin can't withdraw an invitation", bob.uninvite(inv, C), /admin/);
await alice.uninvite(inv, C);
ok("an admin withdraws an invitation", !(await alice.group(inv))!.invited.includes(C));
await expectErr("a withdrawn invitee can't join", carol.join(inv, "Carol"), /invite-only|invited/);
await expectErr("the last admin can't leave while others remain", alice.leave(inv), /only admin/);

let st = await alice.standing(gid);
ok("no ratings → trust inactive (one person one vote)", st.trustActive === false, st);
await alice.rate(gid, B, 4);
st = await alice.standing(gid);
ok("alice (admin, 5) rates bob 4 → bob capped at level 4", st.trustActive && st.levels[A] === 5 && st.levels[B] === 4, st.levels);

const iid = makeId("Plant what");
const roll = (await alice.group(gid))!.members.map((m) => m.addr);
await alice.openIssue(iid, gid, "What do we plant?", "approval", ["Tomatoes", "Beans"], roll);
let is = await bob.issue(iid);
ok("alice opens an issue with the group roll", !!is && is.voters.length === 3 && is.options.length === 2, is);
ok("issue listed under the group", (await bob.issueIds(gid)).includes(iid));
await bob.addOption(iid, "Squash");
await carol.delegate(gid, B, iid);
await Promise.all([alice.cast(iid, ["Tomatoes"]), bob.cast(iid, ["Beans", "Squash"])]);
await alice.setRoll(iid, roll);
is = await alice.issue(iid);
ok("a roll change after voting began is logged with the ballots already in", is!.rollLog.length === 1 && is!.rollLog[0].ballotsBefore === 2 && is!.rollLog[0].voters === 3, is!.rollLog);
is = await alice.issue(iid);
ok("two ballots recorded", Object.keys(is!.ballots).length === 2, is!.ballots);
let out = await alice.outcome(gid, iid);
// weights: alice 1+5=6; bob 1+4=5 plus carol (delegated, level 0) 1 = 6.  Tie 6–6 between Tomatoes and Beans/Squash.
ok("weights come from the node: alice 6, bob 6 (5 + carol's delegated 1)", out.weights[A] === 6 && out.weights[B] === 6, out.weights);
ok("tally names a winner", typeof out.winner === "string", out.winner);
await carol.cast(iid, ["Beans"]);
out = await alice.outcome(gid, iid);
ok("carol voting directly overrides her delegation", out.weights[B] === 5 && out.weights[C] === 1 && out.winner === "Beans", out);
await expectErr("bob can't close alice's issue", bob.close(iid), /opened/);
await alice.close(iid);
await expectErr("closed issue refuses ballots", bob.cast(iid, ["Tomatoes"]), /closed/);
await expectErr("only the opener can propose a result", bob.propose(iid, "Squash"), /opened/);
await alice.propose(iid, out.winner);
is = await alice.issue(iid);
ok("closed, with alice's proposed result recorded", is!.status === "closed" && is!.results[A] === "Beans", is);

// A censure counts only from members at or above the target's level, so bob (4)
// and carol (0) cannot discredit alice (5) — the admin root is not toppled by
// lower-trust members.
await Promise.all([bob.censure(gid, A, true), carol.censure(gid, A, true)]);
st = await alice.standing(gid);
ok("lower-trust members cannot discredit an admin", !st.discredited.includes(A), st);
await Promise.all([bob.censure(gid, A, false), carol.censure(gid, A, false)]);
// Lift carol to 4; then alice (5) and carol (4) — every eligible peer of bob — censure bob.
await alice.rate(gid, C, 4);
await Promise.all([alice.censure(gid, B, true), carol.censure(gid, B, true)]);
st = await alice.standing(gid);
ok("⅔ of eligible peers censure bob → discredited, level 0", st.discredited.includes(B) && (st.levels[B] ?? 0) === 0, st);
ok("alice, who vouched for bob at 4, is slashed", (st.levels[A] ?? 0) < 5, st.levels);
await alice.censure(gid, B, false);
st = await alice.standing(gid);
ok("withdrawing a censure lifts it", !st.discredited.includes(B), st);

// Group/4, still running in older communities, stores a delegation from anyone.
// Someone outside the group must not add a vote by it.
{
  const answer = await new RNode(NODE, genesis).deploy(`new return in {\n${core.installGroupProgram()}\n}`, KEYS.alice, { phloLimit: 2_000_000 });
  const v4 = { ...c, group: JSON.stringify(answer).match(/rho:id:[a-z0-9]+/)![0] };
  const old = (k: keyof typeof KEYS) => new Gov(v4, () => KEYS[k]);
  const og = makeId("Older group"), oi = makeId("Older vote");
  await old("alice").createGroup(og, "Older group", "invite");
  await old("alice").invite(og, B);
  await old("bob").join(og, "Bob");
  await old("alice").openIssue(oi, og, "Tea or coffee?", "approval", ["Coffee", "Tea"], [A, B]);
  await Promise.all([old("alice").cast(oi, ["Coffee"]), old("bob").cast(oi, ["Tea"])]);
  const before = await old("alice").outcome(og, oi);
  await old("carol").delegate(og, B, null);
  await old("carol").delegate(og, B, oi);
  ok("Group/4 stores an outsider's delegation", (await old("alice").group(og))!.deleg[C] === B);
  const after = await old("alice").outcome(og, oi);
  ok("an outsider's delegation adds no vote", after.weights[B] === 1 && after.weights[A] === 1 && after.winner === before.winner, after);
  await old("alice").invite(og, C);
  await old("carol").join(og, "Carol");
  const joined = await old("alice").outcome(og, oi);
  ok("the same delegation counts once she is a member", joined.weights[B] === 2, joined.weights);
}

// A community poll: nobody here is on a list, and trust and delegation don't reach it.
{
  const lunch = makeId("Lunch?");
  await alice.openPoll(lunch, "Lunch?", "approval", ["Pizza", "Soup"]);
  ok("an unvoted poll has no winner", (await bob.pollOutcome(lunch)).winner === null);
  await Promise.all([alice.cast(lunch, ["Pizza"]), bob.cast(lunch, ["Soup"]), carol.cast(lunch, ["Soup"])]);
  const out = await carol.pollOutcome(lunch);
  ok("each key has one vote in a poll, whatever its trust or delegations",
    [A, B, C].every((k) => out.weights[k] === 1) && out.winner === "Soup", out);
  await carol.openIssue("not-a-poll", POLLS_GID, "Only mine", "approval", ["Yes", "No"], [C]);
  ok("a vote with a list is not a poll, wherever it is filed",
    JSON.stringify((await alice.polls())?.map((i) => i.id)) === JSON.stringify([lunch]) && (await alice.poll("not-a-poll")) === null);
  await expectErr("only its opener closes a poll", bob.close(lunch), /opened/);
}

// A vote open to everyone (Issue/6): any key can cast, and the group counts its own —
// members now, plus whoever was on the list it opened with.
ok("a fresh install supports votes open to everyone", await alice.supportsOpenToAll());
const og = makeId("Choir");
await alice.createGroup(og, "Choir", "open");
await bob.join(og, "Bob");
const oiid = makeId("Which carol");
await alice.openIssue(oiid, og, "Which carol?", "approval", ["Silent Night", "Jingle Bells"], [A, B], undefined, true);
ok("it is marked open to everyone", (await alice.issue(oiid))!.anyone === true);
await bob.cast(oiid, ["Jingle Bells"]);
await bob.leave(og);
await carol.join(og, "Carol");
await Promise.all([carol.cast(oiid, ["Jingle Bells"]), dave.cast(oiid, ["Silent Night"])]);
out = await alice.outcome(og, oiid);
ok("a member who joined after it opened votes without being added", !!out.ballots[C], out.ballots);
ok("a member who left keeps the vote they had when it opened", !!out.ballots[B], out.ballots);
ok("a non-member's ballot is stored but not counted", !!(await alice.issue(oiid))!.ballots[D] && !out.ballots[D], out.ballots);
ok("the node's tally counts only those ballots", out.winner === "Jingle Bells", out);
await alice.closeOpenVote((await alice.issue(oiid))!, Object.keys(out.ballots));
await carol.leave(og);
await dave.join(og, "Dave");
const closedOut = await alice.outcome(og, oiid);
ok("after closing, a leaver still counts and a late joiner's old ballot still doesn't",
  !!closedOut.ballots[C] && !closedOut.ballots[D] && closedOut.winner === "Jingle Bells", closedOut.ballots);

await bob.send(A, "note", { subject: "Hello", body: "Seeds arrive Tuesday" });
const counts = await carol.inboxCounts(A);
ok("anyone can see alice has 1 note (count only)", counts.note === 1, counts);
const msgs = await alice.receive();
ok("alice receives it, stamped from bob", msgs.length === 1 && msgs[0].from === B && msgs[0].fields.body === "Seeds arrive Tuesday", msgs);
ok("receiving empties the locker", Object.keys(await carol.inboxCounts(A)).length === 0);

console.log(`\n${pass} ok, ${fail} failed  (${Math.round((Date.now() - t0) / 1000)}s)`);
process.exit(fail ? 1 : 0);
