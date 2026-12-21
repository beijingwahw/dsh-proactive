// Post hoc only. Factor the retained evidence before and during the test.
import { InspectionTrial } from '../../../../src/runtime/file-inspection-regret-trial.ts';
import { posterior, inspectionSample } from '../../../../src/runtime/file-inspection-design.ts';
import { planJointInspection } from '../../../../src/runtime/file-inspection-joint.ts';
import { sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const prior=read('prior'),cells=prior.cells;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const rows=[];
for(const batch of [155,156,158,159,160,162,163]){
  const root='../phase3-batch'+batch+'/';
  const {cases}=read(root+'inputs'),{tapes}=read(root+'protocol');
  for(let k=0;k<4;k++){
    const panel=cases.filter((_,j)=>j%4===k);
    const n=panel.length;
    const trial=new InspectionTrial(prior,'minimax',n);
    const history=[],methods={};
    const initial=panel.map(()=>cells.map(()=>1/cells.length));
    function observe(actions,i){
      return panel.map(({values,draws},j)=>{
        const a=actions[j],first=a%2, roles=[String(first),String(1-first)];
        const inspected=a>=2?values[i][first]<=1000:null;
        const draw=draws[i][1];
        const chosen=Number(sampleFileAction(roles,roles[Number(inspected===false)],draw).chosen);
        return {draw,chosen,inspected,hit:values[i][chosen]<=1000};
      });
    }
    const update=(weights,samples,extra)=>weights.map((m,j)=>
      posterior(cells,m,extra?samples[j]:{...samples[j],disclosed:null}));
    for(let i=0;i<48;i++){
      const p=trial.plan(panel.map(c=>i<32?c.swaps[i]:0),tapes[k][i]);
      const actions=p.quotes.map((q,j)=>q.first+2*Number(p.selected===j));
      history.push(trial.settle(observe(actions,i)).samples);
    }
    for(const retained of ['direct','paired']){
      const seed=history.reduce((m,x)=>update(m,x,retained==='paired'),initial);
      for(const test of ['freeze','direct','paired','skip']){
        const path=[];
        let weights=seed;
        for(let i=48;i<96;i++){
          const p=planJointInspection(weights.map(weights=>({cells,weights})),1,false,(i-32)%n);
          const a=p.candidates[p.chosen].actions;
          const actions=test==='skip'?a.map((_,j)=>Number(p.forecasts[j][1]>p.forecasts[j][2]+1e-12)):a;
          const facts=observe(actions,i);
          const samples=facts.map((f,j)=>inspectionSample(f,actions[j]%2,actions[j]>=2));
          if(test!=='freeze')weights=update(weights,samples,test==='paired');
          path.push({actions,hits:facts.map(f=>f.hit),weights:digest(weights)});
        }
        methods[retained+'-'+test]=path;
      }
    }
    rows.push({batch,k,history,methods});
  }
}
console.log(JSON.stringify(rows));
