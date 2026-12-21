import { revisionBounds, auditDecision } from '../../../../src/runtime/file-inspection-revision-bounds.ts';
import assert from 'node:assert/strict';
const G=2**48, hex=x=>x.repeat(64);
const revision={tenant:'paired',protocol:hex('a'),source:hex('b'),date:'2026-11-01',
  snapshots:['1'.repeat(40),'2'.repeat(40)],normalization:hex('c'),metric:'valid-config-change.v1'};
const item={receipt:hex('d'),revision,order:0,draw:G/2,observed:0,hit:false,inspected:null,
  selected:0,direct:0,target:[G/2,G/2,0,0]};
const peer={...item,receipt:hex('e'),order:1,hit:true,target:[G,0,0,0]};
const bounds=rows=>revisionBounds(rows).interval;
assert.deepEqual(bounds([item]),[0,5.25]);
assert.deepEqual(bounds([item,peer]),[5.25,5.25]);
assert.deepEqual(bounds([peer,item]),[5.25,5.25]);
assert.deepEqual(bounds([item,{...peer,hit:false}]),[0,0]);
assert.deepEqual(bounds([item,{...peer,order:0,hit:false}]),[0,5.25]);
assert.deepEqual(bounds([{...item,hit:true}]),[-5.25,0]);
assert.deepEqual(bounds([{...item,target:[0,0,G,0]}]),[-.4,10.1]);
assert.deepEqual(bounds([{...item,target:[0,0,G,0],selected:2,observed:1,hit:true,inspected:false}]),[10.1,10.1]);
assert.throws(()=>revisionBounds([item,item]));
assert.throws(()=>revisionBounds([item,{...peer,order:0}]));
for(const change of [{tenant:'other'},{protocol:hex('b')},{normalization:hex('d')},{source:hex('f')},
    {date:'2026-11-02'},{snapshots:['0'.repeat(40),'2'.repeat(40)]}]){
  assert.deepEqual(bounds([item,{...peer,revision:{...revision,...change}}]),[0,5.25]);
}
for(const change of [{revision:null},{revision:{...revision,metric:'any'}},{order:2},{draw:G},
    {draw:-1},{direct:4},{selected:1},{target:[null,G,0,0]},{target:[1,G,0,0]},
    {inspected:false},{selected:2},{observed:1},{hit:'false'}])assert.throws(()=>bounds([{...item,...change}]));
console.log('Revision identity, conflict, duplicate, negative and grid cases passed.');

// Unknown result spans -5.25..5.25. A single audit can resolve the choice.
// A narrower interval can be valuable even if another interval is wide.
const contested=[item,{...item,receipt:hex('f'),revision:{...revision,tenant:'r'},hit:true}];
const audit=(rows,price)=>auditDecision(revisionBounds(rows),price);
assert.deepEqual(bounds(contested),[-5.25,5.25]);
assert.equal(audit(contested,.4).loss,2.625);
assert.equal(audit(contested,.4).alternativeProbability,.5);
assert.equal(audit(contested,.4).read.site,1);
assert.equal(audit(contested,.4).read.netReduction,2.225);
assert.equal(audit(contested,2.625).read,null);
assert.equal(audit([item],0).read,null);
assert.equal(audit([item],0).alternativeProbability,1);
assert.equal(audit([{...item,hit:true}],0).alternativeProbability,0);
assert.equal(audit([{...item,target:[G,0,0,0]}],0).alternativeProbability,0);
assert.throws(()=>audit([item],-1));
assert.throws(()=>audit([item],NaN));

// Independent check by enumerating all completions and a 1/512 policy grid.
const actions=[0,1,2,3];
let runs=0;
for(const a of actions)for(const b of actions)for(const c of actions)for(const d of actions){
  const rows=[item,{...item,hit:true,receipt:hex('c'),revision:{...revision,tenant:'second'}}]
    .map((x,i)=>({...x,target:actions.map(k=>G*(Number(k===[a,c][i])+Number(k===[b,d][i]))/2)}));
  const pay=(x,h,u)=>10.5*Number(x>=2?h||u:x===0?h:u)-.4*Number(x>=2);
  const outcomes=[false,true].flatMap(i=>[false,true].map(j=>({
    i,j,delta:(pay(a,false,i)+pay(b,false,i)+pay(c,true,j)+pay(d,true,j))/2-10.5
  })));
  const prior=revisionBounds(rows);
  const result=auditDecision(prior,.4);
  assert.ok(Math.abs(prior.interval[0]-Math.min(...outcomes.map(x=>x.delta)))<1e-10);
  assert.ok(Math.abs(prior.interval[1]-Math.max(...outcomes.map(x=>x.delta)))<1e-10);
  function gridLoss(choices){
    let best=Infinity;
    for(let k=0;k<=512;k++)best=Math.min(best,Math.max(...choices.map(x=>Math.max(0,x.delta)-k*x.delta/512)));
    return best;
  }
  const exact=Math.max(...outcomes.map(x=>Math.max(0,x.delta)-result.alternativeProbability*x.delta));
  assert.ok(Math.abs(exact-result.loss)<1e-10);
  const opt=Math.min(gridLoss(outcomes),...['i','j'].map(bit=>.4+Math.max(
    ...[false,true].map(u=>gridLoss(outcomes.filter(x=>x[bit]===u))))));
  const loss=result.read?result.read.residual+.4:result.loss;
  assert.ok(opt>=loss-1e-9&&opt<=loss+22/512);
  runs++;
}
console.log('Compared one-read audit risk with exhaustive completions for',runs,'games.');
