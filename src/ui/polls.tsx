// polls.tsx — community polls: anyone with a key votes, one vote each, nothing binding.
import { useState } from "preact/hooks";
import { type Issue, type Outcome, makeId } from "../chain/gov";
import { gov, learnListed, myAddr } from "../state";
import { Loading, Modal, act, go, nameOf, useAsync } from "./kit";
import { Ballot, OptionsAndMode, Results, STATUS } from "./votes";

const pollHref = (iid: string) => `/p/${encodeURIComponent(iid)}`;
const votes = (i: Issue) => { const n = Object.keys(i.ballots).length; return `${n} vote${n === 1 ? "" : "s"}`; };

function PollCard({ i }: { i: Issue }) {
  const me = myAddr.value;
  return (
    <div class="card click" onClick={() => go(pollHref(i.id))}>
      <div class="row between">
        <h3 style={{ margin: 0 }}>{i.title}</h3>
        <span class={`badge ${STATUS[i.status][1]}`}>{STATUS[i.status][0]}</span>
      </div>
      <div class="row small muted" style={{ marginTop: ".3rem" }}>
        <span>{votes(i)}</span>
        {me && i.ballots[me] && <span class="badge accent">You voted</span>}
      </div>
    </div>
  );
}

/** Home's section. `polls` is null where the community's contract has no polls, and then it isn't shown. */
export function PollsSection({ polls }: { polls: Issue[] | null }) {
  const [adding, setAdding] = useState(false);
  if (!polls) return null;
  const open = polls.filter((i) => i.status !== "closed"), closed = polls.filter((i) => i.status === "closed");
  return (
    <div class="section">
      <div class="row between"><h2 style={{ margin: 0 }}>Community polls</h2><button onClick={() => setAdding(true)}>New poll</button></div>
      <div class="stack" style={{ marginTop: ".7rem" }}>
        {open.length ? open.map((i) => <PollCard key={i.id} i={i} />)
          : <div class="card soft empty">No open polls. Anyone here can ask one, and anyone can vote.</div>}
        {closed.length > 0 && <details><summary>Closed polls ({closed.length})</summary>
          <div class="stack" style={{ marginTop: ".7rem" }}>{closed.map((i) => <PollCard key={i.id} i={i} />)}</div></details>}
      </div>
      {adding && <NewPollModal onClose={() => setAdding(false)} />}
    </div>
  );
}

function NewPollModal({ onClose }: { onClose: () => void }) {
  const G = gov.value!;
  const [title, setTitle] = useState("");
  const [opts, setOpts] = useState<string[]>(["", ""]);
  const [mode, setMode] = useState<"approval" | "ranked">("approval");
  const clean = [...new Set(opts.map((o) => o.trim()).filter(Boolean))];
  const ok = !!title.trim() && clean.length >= 2;
  const create = async () => {
    if (!ok) return;
    const iid = makeId(title);
    onClose();
    if (await act(`Opening the poll “${title.trim()}”`, (t) => G.openPoll(iid, title.trim(), mode, clean, t), {
      risk: "consequential", key: `openPoll:${iid}`, done: "The poll is open.",
    })) go(pollHref(iid));
  };
  return (
    <Modal title="New poll" onClose={onClose}
      actions={<><button onClick={onClose}>Cancel</button><button class="primary" disabled={!ok} onClick={create}>Open poll</button></>}>
      <div class="stack">
        <label class="field">Question<input autoFocus value={title} placeholder="e.g. When should we meet?" onInput={(e) => setTitle((e.target as HTMLInputElement).value)} /></label>
        <OptionsAndMode opts={opts} setOpts={setOpts} mode={mode} setMode={setMode} />
        <p class="muted small">Anyone with a key can vote, without joining a group. Each key has one vote, and the result decides nothing by itself. For a decision, open a vote in a group.</p>
      </div>
    </Modal>
  );
}

export function PollScreen({ iid }: { iid: string }) {
  const G = gov.value!;
  const a = useAsync(async () => {
    const i = await G.poll(iid);
    if (!i) return null;
    const [out, names] = await Promise.all([G.pollOutcome(iid), G.names().catch(() => null)]);
    if (names) learnListed(names, true);
    return { i, out };
  }, [G.c.issue, iid]);
  return (
    <Loading a={a}>{() => a.data ? <PollView {...a.data} />
      : <div class="empty">This poll doesn't exist. <a href="#/">Back to Home</a></div>}</Loading>
  );
}

function PollView({ i, out }: { i: Issue; out: Outcome }) {
  const G = gov.value!;
  const me = myAddr.value;
  return (
    <div>
      <div class="topline"><span class="crumbs"><a href="#/">Home</a> › Community polls ›</span></div>
      <div class="row between">
        <h1 style={{ margin: 0 }}>{i.title}</h1>
        <span class={`badge ${STATUS[i.status][1]}`}>{STATUS[i.status][0]}</span>
      </div>
      <div class="row small muted" style={{ margin: ".4rem 0 1rem" }}>
        <span>Opened by {nameOf(i.by)}</span>
        <span>· {i.mode === "ranked" ? "Ranked choice" : "Approval voting"}</span>
        <span>· {votes(i)}</span>
      </div>
      <p class="callout small">Anyone with a key can vote here, one vote per key. Someone with several keys can vote several times, so read this as a show of opinion: the result isn't a decision.</p>
      <div class="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", alignItems: "start" }}>
        <div class="card">
          <h2>{i.status !== "open" ? "Ballot" : me && i.ballots[me] ? "Your vote (you can change it)" : "Cast your vote"}</h2>
          {i.status === "open" ? <Ballot i={i} /> : <p class="muted">Voting is {i.status === "closed" ? "closed" : "paused"}.</p>}
        </div>
        <Results i={i} out={out} poll />
      </div>
      {me === i.by && i.status !== "closed" && (
        <div class="section card">
          <h3>You opened this poll</h3>
          <button onClick={() => act("Closing the poll", (t) => G.close(i.id, t), {
            risk: "irreversible", key: `close:${i.id}`, confirm: "Close this poll? Nobody can vote in it after that.", done: "The poll is closed.",
          })}>Close the poll</button>
        </div>
      )}
    </div>
  );
}
