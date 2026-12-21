// Training consumes only audited opportunities with verified, matched
// outcomes. No scenario bytes, site identifiers or unused labels enter the fit.
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const G=2**48;
const cells=['stay-hit','stay-miss','switch-hit','switch-miss'];
const load=name=>readFileSync(new URL(name,import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function extract(t){
  let reach=1;
  const records=t.state.records;
  for(let i=8;i<24;i++){
    const r=records[i],q=r.information.decision;
    const offer=q.context.auditOffer;
    assert.equal(offer.version,'audit-lottery.v1');
    const key='inspect:'+offer.preferred;
    const p=q.behaviorProbabilities[key];
    assert.equal(p,Math.floor(G/(25-i))/G);
    assert.equal(q.behaviorProbabilities.none,1-p);
    assert.ok(cells.includes(offer.cell)&&offer.previousDecisionId===records[i-1].decision.id);
    if(q.chosenModel==='none'){
      assert.equal(r.information.attempts,0);
      reach*=1-p;
      continue;
    }
    assert.equal(q.chosenModel,key);
    const o=r.information.observation,ref=r.decision.context.referenceAction;
    assert.equal(r.information.attempts,1);
    assert.ok(r.applied&&r.verdict.conditionalEligible&&r.observation.at<=r.task.deadlineAt);
    assert.equal(o.decisionId,q.id);
    assert.equal(o.scope,offer.preferred);
    assert.equal(o.bytes,r.observation.files[o.scope]);
    assert.ok(o.at<=r.task.deadlineAt);
    const moved=ref.scope!==r.decision.chosenModel;
    if(moved)assert.ok(ref.scope===o.scope&&!o.qualifies);
    const hit=Number(moved&&r.verdict.goalAchieved);
    return {key:t.key,window:i,cell:offer.cell,hit,marginal:reach*p};
  }
}
export function compile(rows){
  const pooled=(1+rows.reduce((s,r)=>s+r.hit,0))/(2+rows.length);
  const n=rows.length;
  assert.ok(n>0);
  const table=cells.map(cell=>{
    const sub=rows.filter(r=>r.cell===cell);
    assert.ok(sub.length>0);
    const w=sub.reduce((s,r)=>s+1/r.marginal,0);
    const wins=sub.reduce((s,r)=>s+r.hit,0);
    const rotated=rows.reduce((s,r,i)=>s+(r.cell===cell?rows[(i+1)%n].hit:0),0);
    return {cell,count:sub.length,wins,rotated,weight:w,
      learned:(wins+4*pooled)/(sub.length+4),permuted:(rotated+4*pooled)/(sub.length+4)};
  });
  return {n,pooled,table};
}

const manifest=JSON.parse(load('./protocol.json'));
const rows=[];
assert.equal(hash(load('./protocol.json')),'e6e34f742ce48a5333958b0e56d7b99cf7c4557dfe8710417f49b9ccad0a6b22');
for(const {key} of manifest.archive){
  const t=JSON.parse(gunzipSync(load('./training/'+key+'-lottery.json.gz')));
  assert.equal(t.key,key);
  assert.equal(t.arm,'lottery');
  const r=extract(t);
  if(r)rows.push(r);
}
const model=compile(rows);
const digest=hash(JSON.stringify(model));
const file='// Generated from verified randomized audits by phase3-batch120/compile.mjs.\n'+
    'export const auditDigest='+JSON.stringify(digest)+';\n'+
    'export const auditModel='+JSON.stringify(model,null,2)+' as const;\n';
const outputs=[['./paid.json',JSON.stringify(rows,null,2)],['./model.json',JSON.stringify({digest,...model},null,2)],
    ['../../../../src/runtime/file-audit-values.ts',file]];
for(const [name,data] of outputs){
  if(process.argv.includes('--record'))writeFileSync(new URL(name,import.meta.url),data,{flag:'wx'});
  else assert.equal(load(name).toString(),data);
}
console.log(JSON.stringify(model));
