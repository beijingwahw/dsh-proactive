// Post-hoc, exogenous inputs. The router sees only admissions and
// results of selected actions. No native execution or efficiency credit.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { InspectionMemoryRouter as Router,routes } from '../../../../src/runtime/file-inspection-memory-router.ts';
import { InspectionTrial as Prefix } from '../../../../src/runtime/file-inspection-adaptive.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import assert from 'node:assert/strict';

const hash=x=>createHash('sha256').update(x).digest('hex');
const raw=(batch,name)=>readFileSync(new URL('../phase3-batch'+batch+'/'+name+'.json',import.meta.url));
const prior=JSON.parse(raw(170,'prior'));
function dispatch(streams,i,actions) {
  return streams.map((s,j)=>{
    const first=actions[j]%2;
    const draw=s.draws[i][1];
    const inspected=actions[j]>=2?s.values[i][first]<=1000:null;
    const order=[String(first),String(1-first)];
    const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
    return {draw,chosen,hit:s.values[i][chosen]<=1000,inspected};
  });
}
const batches=[155,156,158,159,160,162,163,164,165,166,167,168,169,170];
for(const batch of batches) {
  const input=raw(batch,'inputs'),data=JSON.parse(input);
  const protocol=JSON.parse(raw(batch,'protocol'));
  assert.equal(hash(raw(batch,'protocol')),data.protocol);
  assert.deepEqual(JSON.parse(raw(batch,'prior')).cells,prior.cells);
  for(let k=0;k<4;k++) {
    const streams=data.cases.filter((_,j)=>j%4===k);
    const prefix=new Prefix(prior,'none',streams.map(c=>c.key),data.protocol);
    const history=[];
    for(let i=0;i<64;i++){
      const p=prefix.plan(streams.map(c=>i<32?c.swaps[i]:0),protocol.tapes[k][i]);
      const actions=p.quotes.map((q,j)=>q.first+2*Number(p.selected===j));
      const {samples}=prefix.settle(dispatch(streams,i,actions));
      history.push(samples);
    }
    const scope=hash(JSON.stringify([hash(input),batch,k]));
    const records={};
    for(const route of routes) {
      const args=[prior,history,route,scope];
      let model=new Router(...args);
      records[route]=[];
      for(let i=64;i<96;i++){
        const p=model.plan(),w=p.plan;
        const a=w.candidates[w.chosen].actions;
        const facts=dispatch(streams,i,a);
        const status=model.commit(p.key,facts);
        records[route].push({key:p.key,previous:p.previous,actions:a,
          chosen:w.chosen,probabilities:w.probabilities,offers:w.candidates.map(x=>x.now),
          // Save the prospective predictions, not fitted values after settlement.
          forecasts:w.forecasts,experts:p.experts.map(({weight,direct,paired})=>({weight,direct,paired})),
          status});
        if(i===79 && batch===170){
          const saved=model.snapshot();
          const restored=Router.reopen(...args,saved);
          assert.deepEqual(restored.plan(),model.plan());
          model=restored;
        }
      }
    }
    console.log(JSON.stringify({batch,k,scope,records}));
  }
}
