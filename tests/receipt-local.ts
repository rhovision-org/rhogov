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
const paths:string[]=[];
globalThis.fetch=async (url,opts)=>{
 paths.push(String(url));
 const path=new URL(String(url)).pathname;
 if(path==="/api/blocks/0/0")return Response.json([{blockNumber:0,blockHash:genesis}]);
 if(path==="/api/v1/deploy-settlement/sig")return Response.json({deployId:"sig",stage:"finalizedSuccess",settlementConfirmed:true,finalized:true,blockHash});
 if(path==="/api/v1/deploy-status/sig")return Response.json({ProcessedWithSuccess:{block:{blockHash},deployResult:[]}});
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
 saved={...plan,id:vector.proposalId,gid:charter.group.id,mode:"approval",guests:[],rollLog:[],status:"open"};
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
