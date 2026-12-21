// Additional held-memory controls only. The collection history is common.
// Evaluation receives the posterior and time index, never either test label.
import {InspectionTrial} from '../../../../src/runtime/file-inspection-agreement.ts';
import {planJointInspection} from '../../../../src/runtime/file-inspection-joint.ts';
import {posterior} from '../../../../src/runtime/file-inspection-design.ts';
import {sampleFileAction} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
const prior=read('prior'),cells=prior.cells,output=[];
for(const batch of [155,156,158,159,160,162]){
  const key='../phase3-batch'+batch+'/';
  const {cases}=read(key+'inputs'),{tapes}=read(key+'protocol');
  for(let k=0;k<4;k++){
    const panel=cases.filter((_,j)=>j%4===k);
    const trial=new InspectionTrial(prior,'hold',panel.length);
    const history=[];
    for(let i=0;i<48;i++){
      const p=trial.plan(panel.map(s=>i<32?s.swaps[i]:0),tapes[k][i]);
      const facts=panel.map((s,j)=>{
        const first=p.quotes[j].first;
        const inspected=p.selected===j?s.values[i][first]<=1000:null;
        const draw=s.draws[i][1],order=[String(first),String(first^1)];
        const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
        return {draw,chosen,hit:s.values[i][chosen]<=1000,inspected};
      });
      history.push(trial.settle(facts).samples);
    }
    const rows={};
    for(const method of ['train','direct','full','rotated']){
      const observations=structuredClone(history);
      if(method==='train')observations.length=32;
      if(method==='direct')observations.flat().forEach(x=>{x.disclosed=null;});
      if(method==='rotated')for(const h of [false,true]){
        const xs=observations.flat().filter(x=>x.hit===h&&x.disclosed!==null);
        const labels=xs.map(x=>x.disclosed);
        xs.forEach((x,i)=>{x.disclosed=labels[(i+1)%labels.length];});
      }
      const initial=panel.map(()=>cells.map(()=>1/cells.length));
      const weights=observations.reduce((w,day)=>w.map((v,j)=>posterior(cells,v,day[j])),initial);
      rows[method]=panel.map((_,j)=>{
        const p=planJointInspection(weights.map(w=>({cells,weights:w})),1,false,j);
        return {forecast:p.forecasts,action:p.candidates[p.chosen].actions};
      });
    }
    output.push({batch,k,history,rows});
  }
}
console.log(JSON.stringify(output));
