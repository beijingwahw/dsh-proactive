// Exploratory policy composition. Only reveal the chosen arm's previously
// verified receipts after planning. Never pass the unchosen labels to settle.
import {InspectionLossLimit} from '../../../../src/runtime/file-inspection-loss-limit.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const root=folder=>new URL('../phase3-batch'+folder+'/',import.meta.url);
const file=(batch,name)=>readFileSync(new URL(name,root(batch)));
const trace=(b,j,m)=>JSON.parse(gunzipSync(file(b,'traces/'+j+'-'+m+'.json.gz'))).days;
const all=[];
for(const batch of [159]){
  for(let panel=0;panel<4;panel++){
    const mode='design';
    const paths={mask:trace(batch,panel,'design-mask'),candidate:trace(batch,panel,mode)};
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
console.log('Replayed',all.length,'panels under B158 limits');
if(process.argv[2]==='--record')writeFileSync(new URL('limit.json',import.meta.url),JSON.stringify(all),{flag:'wx'});
else assert.deepEqual(all,JSON.parse(file(159,'limit.json')));
