// Exploratory policy composition. Only reveal the chosen arm's previously
// verified receipts after planning. Never pass the unchosen labels to settle.
import {InspectionLossLimit} from '../../../../src/runtime/file-inspection-loss-limit.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const root=folder=>new URL('../phase3-batch'+folder+'/',import.meta.url);
const file=(batch,name)=>readFileSync(new URL(name,root(batch)));
const trace=(b,j,m)=>JSON.parse(gunzipSync(file(b,'traces/'+j+'-'+m+'.json.gz'))).days;
const grid=2**48,low=Math.floor(grid/20),high=Math.floor(19*grid/20);
const slots=[null,0,1];
let checked=0;
for(const baseline of slots)for(const proposed of slots)
for(const allowance of [0,3,4,100,101,104,105])
for(const u of [low-1,low,high-1,high])for(const v of [low-1,low,high-1,high])
for(let k=0;k<16;k++){
  const first=[0,1],guard=new InspectionLossLimit(2,allowance);
  const request={index:48,baseline,proposed,first};
  const receipt=guard.plan(request);
  function play(slot){
    return [u,v].map((draw,j)=>{
      const pass=role=>Boolean(k & (1<<(2*j+role)));
      const inspected=slot===j?pass(first[j]):null;
      const chosen=first[j]^Number(draw>=(inspected===false?low:high));
      return {chosen,hit:pass(chosen),inspected,draw};
    });
  }
  const chosen=play(receipt.selected),state=guard.settle(receipt,chosen);
  const paid=facts=>105*facts.filter(x=>x.hit).length-4*facts.filter(x=>x.inspected!==null).length;
  const gain=paid(chosen)-paid(play(baseline));
  assert.ok(-allowance<=state.floor&&state.floor<=gain);
  checked++;
}
const single=new InspectionLossLimit(1,105);
const receipt=single.plan({index:48,baseline:0,proposed:null,first:[0]});
assert.throws(()=>single.plan(receipt));
assert.throws(()=>single.settle({...receipt,selected:0},[]));
assert.throws(()=>single.settle(receipt,[{chosen:1,draw:0,inspected:null,hit:false}]));
const fact={chosen:0,draw:0,inspected:null,hit:false};
assert.equal(single.settle(receipt,[fact]).floor,4);
assert.throws(()=>single.settle(receipt,[fact]));
const all=[];
for(const batch of [156,158]){
  for(let panel=0;panel<4;panel++){
    const mode=batch===156?'retain':'mix';
    const paths={mask:trace(batch,panel,'mask'),candidate:trace(batch,panel,mode)};
    const n=paths.mask[0].windows.length;
    for(const allowance of [0,105,210,420]){
      const policy=new InspectionLossLimit(n,allowance);
      const events=[];
      for(let i=48;i<96;i++){
        const plan=run=>JSON.parse(run[i].admission).plan;
        const a=plan(paths.candidate),b=plan(paths.mask);
        assert.deepEqual(a.reference,b.reference);
        assert.equal(a.mask,b.selected);
        const receipt=policy.plan({index:i,first:a.reference.map(x=>x.first),proposed:a.selected,baseline:b.selected});
        const run=receipt.selected===b.selected?paths.mask:paths.candidate;
        const chosen=plan(run);
        assert.deepEqual(chosen.probabilities,receipt.probabilities);
        const facts=run[i].windows.map(w=>w.fact);
        const state=policy.settle(receipt,facts);
        events.push({receipt,state,source:JSON.parse(run[i].admission).key});
      }
      all.push({batch,panel,allowance,events});
    }
  }
}
console.log('Exhaustive one-step cases',checked,'replayed panels',all.length);
if(process.argv[2]==='--record')writeFileSync(new URL('limit.json',import.meta.url),JSON.stringify(all),{flag:'wx'});
else assert.deepEqual(all,JSON.parse(file(158,'limit.json')));
