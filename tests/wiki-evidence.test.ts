import { test } from "node:test";
import assert from "node:assert/strict";
import { RNode } from "../src/chain/node";
import { readWikiSupermajority } from "../src/chain/wiki-evidence";
const h="a".repeat(64), a="b".repeat(64), b="c".repeat(64);
test("strict pinned read never falls back when route is unavailable",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>new Response("not found",{status:404}));
  await assert.rejects(()=>new RNode("http://localhost").exploreAt("new x in {x!(1)}",h),/not found/);
  assert.equal(mock.mock.callCount(),1);
  await assert.rejects(()=>new RNode("http://localhost").exploreAt("x","bad"),/Invalid evidence/);
  assert.equal(mock.mock.callCount(),1);
});
test("adapter reads all terms at one hash, uses native weights, refuses unreadable outcomes",async()=>{
  const n=new RNode("http://localhost");
  n.evidenceAnchor=async()=>h;
  const calls:string[]=[];
  let bad=false;
  n.exploreAt=async(term,hash)=>{
    assert.equal(hash,h); calls.push(term);
    if(term.includes('"issueOf"')) return [{gid:"g",by:"alice",mode:"approval",status:"open",options:[a,b],voters:{alice:true,bob:true},ballots:{alice:[a],bob:[b]},results:{}}];
    if(term.includes('"groups"')) return [["g"]];
    if(term.includes('"groupOf"')) return [{members:{alice:{role:"admin"},bob:{role:"member"}}}];
    if(bad) throw new Error("unavailable");
    return [{mode:"approval",weights:{alice:3,bob:1},ballots:{alice:[a],bob:[b]}}];
  };
  const c={name:"test",node:n.url,group:"rho:id:g",issue:"rho:id:i",inbox:"rho:id:n"};
  const out=await readWikiSupermajority(c,"vote",n);
  assert.equal(out.blockHash,h);assert.equal(out.verdict.winner,a);assert.equal(calls.length,4);
  bad=true;await assert.rejects(()=>readWikiSupermajority(c,"vote",n),/unavailable/);
});
