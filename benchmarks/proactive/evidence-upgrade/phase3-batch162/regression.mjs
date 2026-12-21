import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-agreement.ts';
import { FILE_ACTION_GRID as grid, sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const dates=[];
for(const mode of modes){
  const trial=new InspectionTrial(prior,mode,3);
  for(let i=0;i<96;i++){
    const coin=(grid/4+13*i+(i%7)*Math.floor(grid/7))%grid;
    const p=trial.plan([0,0,0],coin);
    assert.throws(()=>trial.plan([0,0,0],coin));
    const saved=structuredClone(p);
    const facts=p.quotes.map(({first},j)=>{
      const draw=[0,grid-1,Math.floor(grid/20),Math.floor(grid*19/20)-1,grid/2][(i+j)%5];
      const labels=[(i+2*j)%5<2,(i+3*j)%7<4];
      const inspected=p.selected===j?labels[first]:null;
      const order=[String(first),String(1-first)];
      const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
      return {draw,chosen,hit:labels[chosen],inspected};
    });
    p.writePair=!p.writePair;
    p.selected=null;
    p.quotes[0].first=1-p.quotes[0].first;
    assert.throws(()=>trial.settle(facts.slice(1)));
    assert.throws(()=>trial.settle([{...facts[0],draw:grid},...facts.slice(1)]));
    dates.push({plan:saved,facts,state:trial.settle(facts)});
    assert.throws(()=>trial.settle(facts));
  }
  assert.throws(()=>trial.plan([0,0,0],0));
}
console.log(JSON.stringify({modes,dates}));
