// Post-hoc replay on every previously used compatible batch. No native credit.
import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-window-trial.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
for (const batch of [155,156,158,159,160,162,163,164,165,166,167,168]) {
  const raw=name=>readFileSync(new URL('../phase3-batch'+batch+'/'+name+'.json',import.meta.url));
  const data=JSON.parse(raw('inputs')), protocol=JSON.parse(raw('protocol'));
  assert.deepEqual(prior,JSON.parse(raw('prior')));
  assert.equal(hash(raw('protocol')),data.protocol);
  for (let k=0;k<4;k++) {
    const panel=data.cases.filter((_,i)=>i%4===k);
    const policy=modes.map(m=>new InspectionTrial(prior,m,panel.map(x=>x.key),data.protocol));
    const history=[];
    for (let i=0;i<96;i++) {
      const plans=policy.map(t=>t.plan(panel.map(x=>i<32?x.swaps[i]:0),protocol.tapes[k][i]));
      const records=plans.map((p,id)=>{
        const first=p.quotes.map(q=>q.first);
        const facts=panel.map((x,j)=>{
          const draw=x.draws[i][1],a=first[j];
          const inspected=j===p.selected?x.values[i][a]<=1000:null;
          const order=[String(a),String(1-a)];
          const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
          return {draw,chosen,inspected,hit:x.values[i][chosen]<=1000};
        });
        const state=policy[id].settle(facts);
        return {first,selected:p.selected,predictions:p.quotes.map(q=>q.joint),
          advantage:p.window?.advantage??null,heads:state.weights,hits:facts.map(f=>f.hit)};
      });
      if(i>=64)history.push(records);
    }
    console.log(JSON.stringify({batch,k,modes,history}));
  }
}
