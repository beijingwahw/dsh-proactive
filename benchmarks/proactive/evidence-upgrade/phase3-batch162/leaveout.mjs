// Retrospective sensitivity to the set of rival streams. Same per-panel
// daily quota, same draws and original relative order of surviving streams.
import {InspectionTrial} from '../../../../src/runtime/file-inspection-agreement.ts';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const {cases,eligible}=read('inputs'),{tapes}=read('protocol'),prior=read('prior');
const modes=['agree','shadow','joint','myopic','hold'];
for(let removed=-1;removed<eligible.length;removed++){
  for(let k=0;k<4;k++){
    const panel=cases.filter((_,i)=>i%4===k&&Math.floor(i/4)!==removed);
    for(const mode of modes){
      const trial=new InspectionTrial(prior,mode,panel.length);
      const days=[];
      for(let i=0;i<96;i++){
        const p=trial.plan(panel.map(s=>i<32?s.swaps[i]:0),tapes[k][i]);
        const snapshot=JSON.stringify(p);
        const facts=panel.map((s,j)=>{
          const first=p.quotes[j].first;
          const inspected=p.selected===j?s.values[i][first]<=1000:null;
          const draw=s.draws[i][1],order=[String(first),String(first^1)];
          const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
          return {draw,chosen,hit:s.values[i][chosen]<=1000,inspected};
        });
        const state=trial.settle(facts);
        assert.equal(JSON.stringify(p),snapshot);
        days.push([p.quotes.map(q=>q.first),p.selected,p.writePair,state.weights,state.directWeights]);
      }
      console.log(JSON.stringify({removed,k,mode,days}));
    }
  }
}
