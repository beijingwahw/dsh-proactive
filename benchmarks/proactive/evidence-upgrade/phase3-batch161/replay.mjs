// Replay only. No deployment, model calls, new labels or measured tool costs.
// This adapter can see the file pair. The planner receives just the chosen
// action outcome and, when actually paid, the inspected bit.
import {InspectionTrial,modes} from './trial.ts';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const spec=read('protocol'),prior=read('prior');
const version='paired-replay.v1';
const rows=[];
for(const batch of spec.archives){
  const key='../phase3-batch'+batch+'/';
  const data=read(key+'inputs'),{tapes}=read(key+'protocol');
  assert.deepEqual(read(key+'prior'),prior);
  for(let k=0;k<4;k++){
    const streams=data.cases.filter((_,j)=>j%4===k);
    for(const mode of modes){
      const trial=new InspectionTrial(prior,mode,streams.length);
      const days=[];
      for(let i=0;i<96;i++){
        const p=trial.plan(streams.map(c=>i<32?c.swaps[i]:0),tapes[k][i]);
        const before=JSON.stringify(p);
        const facts=streams.map((stream,j)=>{
          const draw=stream.draws[i][1];
          const first=p.quotes[j].first;
          const inspected=p.selected===j?stream.values[i][first]<=1000:null;
          const roles=[String(first),String(1-first)];
          const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
          return {draw,chosen,inspected,hit:stream.values[i][chosen]<=1000};
        });
        const state=trial.settle(facts);
        assert.equal(before,JSON.stringify(p));
        days.push({quotes:p.quotes.map(q=>q.joint),first:p.quotes.map(q=>q.first),
          selected:p.selected,probabilities:p.readProbabilities,choice:p.joint?.chosen??null,
          value:p.joint?.candidates[p.joint.chosen].value??null,state});
      }
      rows.push({batch,k,mode,days});
    }
  }
}
console.log(JSON.stringify({version,rows}));
