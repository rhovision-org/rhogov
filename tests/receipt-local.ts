// #291 shared-vector conformance: identical proposal ID/title/hash mapping.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { opening } from "../src/chain/charter-policy.js";
import { proposalId, parseCharterTitle, encodeCharterTitle, readCharterIssue,
         verifyCharterSignatures, type ExportedCharter } from "../src/chain/success-charter";
import { revAddressOf } from "../src/chain/keys";
const vector=JSON.parse(readFileSync(new URL("../contract/success-charter-1-vector.json",import.meta.url),"utf8"));
const key=new Uint8Array(32).fill(1);
const anchor=vector.content.proposer;
const digest=sha256(new TextEncoder().encode("qos:success-charter/1:handoff\n"+vector.charterHash+"\n"+anchor));
const signature=secp256k1.sign(digest,key,{prehash:false,format:"compact"});
const pub=secp256k1.getPublicKey(key,true);
const toHex=(b:Uint8Array)=>[...b].map((n)=>n.toString(16).padStart(2,"0")).join("");
const charter:ExportedCharter={...vector.content,charterHash:vector.charterHash,
    signatures:["sc1:"+anchor+":"+toHex(pub)+":"+toHex(signature)]};
import {Gov} from "../src/chain/gov";
const gov = new Gov({name:"trial",node:"http://127.0.0.1:1",inbox:"rho:id:i",group:"rho:id:g",issue:"rho:id:s"},()=>toHex(key));
const account=revAddressOf(toHex(key));
const peers=[{addr:account,role:"admin"},{addr:"member2",role:"member"}];
const plan=opening(charter,peers.map(m=>m.addr));
let saved:any=null, submitted=0, preview="";
const map=new Map();
Object.defineProperty(globalThis,"localStorage",{value:{getItem:(k:string)=>map.get(k),setItem:(k:string,v:string)=>map.set(k,v)}});
gov.group=async()=>({members:peers} as any);
gov.issue=async()=>saved;
const genesis="11".repeat(32),blockHash="22".repeat(32);
let mode="match";
let resultMode="opened";
const paths:string[]=[];
globalThis.fetch=async (url,opts)=>{
 paths.push(String(url));
 const path=new URL(String(url)).pathname;
 if(path==="/api/blocks/0/0")return Response.json([{blockNumber:0,blockHash:genesis}]);
 if(path==="/api/v1/deploy-settlement/sig")return Response.json({
   deployId:resultMode==="wrongSig"?"other":"sig",
   stage:resultMode==="unfinalized"?"includedUnfinalized":"finalizedSuccess",
   settlementConfirmed:resultMode!=="unconfirmed",finalized:resultMode!=="unfinalized",
   blockHash:resultMode==="wrongSettlementBlock"?"55".repeat(32):blockHash});
 if(path==="/api/v1/deploy-status/sig"){
   const opened=["opened",vector.proposalId,charter.group.id,account];
   const answers:Record<string,unknown[]>={opened:[opened],already:[["already",vector.proposalId]],empty:[],
     wrongId:[["opened","other",charter.group.id,account]],wrongGroup:[["opened",vector.proposalId,"other",account]],
     wrongOpener:[["opened",vector.proposalId,charter.group.id,"other"]],duplicate:[opened,opened],
     wrongBlock:[opened],error:[["gov-error","no facet"]]};
   return Response.json({ProcessedWithSuccess:{block:{blockHash:resultMode==="wrongBlock"?"33".repeat(32):blockHash},
      deployResult:answers[resultMode].map(data=>({ExprTuple:{data}}))}});
 }
 if(path==="/api/explore-deploy-by-block-hash"){
   const body=JSON.parse(String(opts?.body));
   assert.equal(body.blockHash,blockHash);
   assert.equal(body.usePreStateHash,false);
   const isGroup=body.term.includes('"groupOf"');
   const members={[account]:{role:"admin"},[mode==="swap"?"replacement":"member2"]:{role:"member"}};
   const data=isGroup?{members,admins:{[account]:true}}:{...saved,ballots:{},voters:{[account]:true,member2:true},guests:{}};
   return Response.json({block:mode==="missing"?{}:{blockHash:mode==="tip"&&!isGroup?"44".repeat(32):blockHash},
      expr:mode==="double"?[data,data]:[data]});
 }
 throw Error(path);
};
gov.node.submit=async(term,key,limit,beforeSend)=>{
 beforeSend?.("sig",genesis);
 assert.equal(term,preview);
 assert.ok(term.includes(plan.title)&&term.includes(account)&&term.includes("member2"));
 assert.ok(!term.includes("objectives"));
 submitted++;
 saved={...plan,id:vector.proposalId,gid:charter.group.id,by:account,mode:"approval",guests:[],rollLog:[],status:"open"};
 return "sig";
};
const tick=Object.assign(()=>{},{review:async(term:string)=>{preview=term;return true}});
await assert.rejects(gov.handoffSuccessCharter(charter,Object.assign(()=>{},{review:async()=>{peers.push({addr:"late",role:"member"});return true}})),/electorate changed/);
peers.pop();
assert.equal(submitted,0);
const first=await gov.handoffSuccessCharter(charter,tick);
assert.deepEqual(first.openingReceipt,{sig:"sig",genesis,blockHash});
assert.ok(Object.isFrozen(first.openingReceipt));
assert.equal(first.artifact,"hash-verified");
assert.equal(first.status,"pending");
assert.equal(first.openingEvidence,"reported-opened");
assert.equal((await gov.handoffSuccessCharter(charter,tick)).submitted,false);
assert.equal(submitted,1);
saved.status="closed";saved.ballots={[account]:["approve"]};
assert.equal((await gov.successCharterBallotAudit(charter.group.id,charter.charterHash)).finding,"no-quorum");
console.log("PASS client preview, changed membership, archive read-back, idempotency, quorum");

for(mode of ["tip","missing","swap","double"]){
 await assert.rejects(gov.readCharterOpening(charter, first.openingReceipt!), /inconsistent pinned|electorate/);
 console.log("PASS refused",mode);
}
assert.equal(paths.some(x=>x.endsWith("/blocks/1")||x.endsWith("/explore-deploy")),false);
// Independent submission with the read-back served from a different block.
saved=null;
mode="tip";
const ambiguous=await gov.handoffSuccessCharter(charter,tick);
assert.equal(ambiguous.status,"unknown");
assert.equal(ambiguous.submitted,true);
assert.deepEqual(ambiguous.openingReceipt,first.openingReceipt);
mode="match";
const recovered=await gov.readCharterOpening(charter,ambiguous.openingReceipt!);
assert.equal(recovered.status.status,"pending");
assert.equal(submitted,2);
console.log("PASS retained receipt and read-only recovery");

// Stage 6.4: identical post-state, different transaction result.
resultMode="already";
const existing=await gov.readCharterOpening(charter,first.openingReceipt!);
assert.equal(existing.openingEvidence,"already");
assert.equal(existing.status.status,"pending");
for(const bad of ["empty","wrongId","wrongGroup","wrongOpener","duplicate","wrongBlock","error"]){
 resultMode=bad;
 await assert.rejects(gov.readCharterOpening(charter,first.openingReceipt!), /opening result|opener mismatch|execution mismatch/i);
 console.log("PASS rejected opening provenance",bad);
}
resultMode="opened";
assert.equal((await gov.readCharterOpening(charter,first.openingReceipt!)).openingEvidence,"reported-opened");
assert.equal(submitted,2);
console.log("PASS distinguished opened/already without another submission; neither proves ratification");

for (const bad of ["unfinalized","unconfirmed","wrongSig","wrongSettlementBlock"]) {
 resultMode=bad;
 await assert.rejects(gov.readCharterOpening(charter,first.openingReceipt!), /settlement|deploy/i);
 console.log("PASS rejected receipt",bad);
}
resultMode="opened";
await assert.rejects(gov.readCharterOpening(charter,{...first.openingReceipt!,genesis:"77".repeat(32)}), /chain|network/i);
console.log("PASS rejected receipt wrong genesis");
// An initial miss followed by an already response models a competing open.
saved=null;
resultMode="already";
const raced=await gov.handoffSuccessCharter(charter,tick);
assert.equal(raced.submitted,true);
assert.equal(raced.openingEvidence,"already");
assert.equal(raced.status,"pending");
assert.equal(submitted,3);
const repeat=await gov.handoffSuccessCharter(charter,tick);
assert.equal(repeat.submitted,false);
assert.equal(repeat.openingEvidence,"unverified");
assert.equal(submitted,3);
console.log("PASS concurrent-open response and pre-existing read remain pending");

// Stage 6.4-C: two receipt-bound snapshots; no writes in the closing audit.
const closeBlock="66".repeat(32);
const closeReceipt={sig:"close-sig",genesis,blockHash:closeBlock};
const openReceipt=first.openingReceipt!;
let closeMode="match";
let closeBallots:Record<string,unknown>={[account]:["approve"],member2:["approve"]};
let closeWeights:Record<string,unknown>={[account]:2,member2:1};
let closeWinner:unknown="approve";
const auditPaths:string[]=[];
globalThis.fetch=async(url,opts)=>{
 const path=new URL(String(url)).pathname;
 auditPaths.push(path);
 if(path==="/api/blocks/0/0")return Response.json([{blockNumber:0,blockHash:genesis}]);
 if(path.startsWith("/api/v1/deploy-settlement/")){
   const sig=path.split("/").at(-1), closing=sig==="close-sig";
   const fail=closing&&closeMode==="unfinalized";
   return Response.json({deployId:sig,stage:fail?"includedUnfinalized":"finalizedSuccess",
     finalized:!fail,settlementConfirmed:!fail,blockHash:closing?closeBlock:blockHash});
 }
 if(path.startsWith("/api/v1/deploy-status/")){
   const closing=path.endsWith("/close-sig");
   const answer=closing?["closed",closeMode==="wrongId"?"other":vector.proposalId]:
      closeMode==="already"?["already",vector.proposalId]:["opened",vector.proposalId,charter.group.id,account];
   return Response.json({ProcessedWithSuccess:{block:{blockHash:closing&&closeMode==="wrongExecutionBlock"?"33".repeat(32):closing?closeBlock:blockHash},
     deployResult:(closing&&closeMode==="duplicate"?[answer,answer]:[answer]).map(data=>({ExprTuple:{data}}))}});
 }
 if(path==="/api/explore-deploy-by-block-hash"){
   const body=JSON.parse(String(opts?.body));
   assert.equal(body.usePreStateHash,false);
   assert.ok([blockHash,closeBlock].includes(body.blockHash));
   const closing=body.blockHash===closeBlock;
   const group=body.term.includes('"groupOf"');
   const tally=body.term.includes("rho:gov:tally");
   if(tally)assert.equal(body.blockHash,closeBlock);
   const data=group?{members:{[account]:{role:"admin"},member2:{role:"member"},
       ...(closing?{late:{role:"member"}}:{})},admins:{[account]:true}}:
     tally?{ballots:closeMode==="ballotMismatch"?{[account]:["reject"]}:closeBallots,
       weights:closeWeights,winner:closeWinner,mode:"approval"}:
     {gid:charter.group.id,by:closing&&closeMode==="opener"?"other":account,
       title:plan.title,mode:"approval",options:plan.options,
       status:closing&&closeMode!=="open"?"closed":"open",
       voters:closing&&closeMode==="roll"?{[account]:true,late:true}:
         ((closing&&closeMode==="falseVoter")||(!closing&&closeMode==="openFalseVoter"))?{[account]:true,member2:false}:{[account]:true,member2:true},
       guests:closing&&closeMode==="guest"?{late:true}:{},
       rollLog:closing&&closeMode==="editedRoll"?[{seq:1}]:[],
       ballots:closing?closeBallots:{},results:{}};
   const wrong=closing&&((tally&&closeMode==="wrongTallyBlock")||(!tally&&!group&&closeMode==="wrongIssueBlock"));
   return Response.json({block:closing&&tally&&closeMode==="missingTallyBlock"?{}:{blockHash:wrong?"44".repeat(32):body.blockHash},expr:[data]});
 }
 throw Error(path);
};
const closingAudit=()=>gov.readCharterClosing(charter,openReceipt,closeReceipt);
const positive=await closingAudit();
assert.equal(positive.finding,"majority");
assert.equal(positive.status,"pending");
assert.equal(positive.closingEvidence,"reported-closed");
assert.equal(positive.snapshot,"closing-block-post-state");
console.log("PASS pinned closing diagnostic; late member not added to frozen roll; remains pending");
for(const bad of ["already","unfinalized","wrongId","duplicate","wrongExecutionBlock","wrongTallyBlock","wrongIssueBlock",
  "missingTallyBlock","roll","falseVoter","openFalseVoter","guest","editedRoll","opener","open","ballotMismatch"]){
 closeMode=bad;
 await assert.rejects(closingAudit());
 console.log("PASS rejected closing",bad);
}
closeMode="match";
await assert.rejects(gov.readCharterClosing(charter,openReceipt,openReceipt),/separate receipt/);
await assert.rejects(gov.readCharterClosing(charter,openReceipt,{...closeReceipt,genesis:"77".repeat(32)}),/original chain/);
closeBallots={[account]:["approve"]};closeWeights={[account]:1};
assert.equal((await closingAudit()).finding,"no-quorum");
closeBallots={[account]:["approve"],member2:["abstain"]};closeWeights={[account]:2,member2:2};
assert.equal((await closingAudit()).finding,"no-majority");
closeWeights={[account]:3,member2:1};
assert.equal((await closingAudit()).finding,"majority");
for(const weights of [{[account]:1},{[account]:-1,member2:2},{[account]:Number.MAX_SAFE_INTEGER+1,member2:1}]){
 closeWeights=weights;await assert.rejects(closingAudit(),/invalid native weight/);
}
closeWeights={[account]:3,member2:1};closeWinner="reject";
await assert.rejects(closingAudit(),/inconsistent native tally/);
closeWinner="approve";
closeBallots={[account]:["approve"],late:["approve"]};
await assert.rejects(closingAudit(),/invalid charter ballot/);
closeBallots={[account]:["approve","reject"],member2:["approve"]};
await assert.rejects(closingAudit(),/invalid charter ballot/);
assert.ok(!auditPaths.some(p=>p==="/api/deploy"||p==="/api/explore-deploy"||p==="/api/blocks/1"));
assert.equal(submitted,3);
console.log("PASS quorum, abstention, integer weights, outsider, ambiguous ballot, separate chain/receipt and read-only boundary");
