import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-regret-trial.ts';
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
    if(p.lottery) p.lottery.probabilities.fill(0);
    p.selected=null;
    p.quotes[0].first=1-p.quotes[0].first;
    assert.throws(()=>trial.settle(facts.slice(1)));
    assert.throws(()=>trial.settle([{...facts[0],draw:grid},...facts.slice(1)]));
    dates.push({plan:saved,facts,state:trial.settle(facts)});
    assert.throws(()=>trial.settle(facts));
  }
  assert.throws(()=>trial.plan([0,0,0],0));
}
import {regretEnvelope, sampleMenu} from '../../../../src/runtime/file-inspection-regret.ts';
let seed=81;
const draw=()=> (seed=Math.imul(1664525,seed)+1013904223>>>0)%17-8;
const games=[];
for(let i=0;i<256;i++){
  const table=Array.from({length:1+i%16},(_,j)=>({
    actions:[0,1,2,3].map(k=>j>>k&1),direct:draw(),paired:draw()
  }));
  if(i%5===0)for(const a of table)a.paired=-a.direct;
  if(i%7===0)for(const a of table)a.paired=0;
  const envelope=regretEnvelope(table);
  games.push({table,envelope});
  const menu={table,direct:0,envelope};
  for(const mode of ['behavior','minimax']){
    let sum=0;
    const {probabilities}=sampleMenu(menu,mode,0);
    for(const [j,p] of probabilities.entries())if(p){
      assert.equal(sampleMenu(menu,mode,sum).choice,j);
      sum+=p*grid;
      assert.equal(sampleMenu(menu,mode,sum-1).choice,j);
    }
    assert.equal(sum,grid);
  }
}
const a={actions:[1,2],direct:0,paired:1};
for(const table of [[],[a,a],[{...a,paired:NaN}],[{...a,actions:[3,2]}]])assert.throws(()=>regretEnvelope(table));
console.log(JSON.stringify({modes,dates,games}));
