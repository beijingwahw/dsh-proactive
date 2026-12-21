// Synthetic dispatch histories. The independent oracle sees no policy code.
import { readFileSync } from 'node:fs';
import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-transition-trial.ts';
import { sampleFileAction, FILE_ACTION_GRID } from '../../../../src/runtime/file-action-sampling.ts';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const streams=['1','2','3'].map(x=>x.repeat(16));
const data=[];
for (const mode of modes) {
  const trial=new InspectionTrial(prior,mode,streams,'a'.repeat(64));
  for (let i=0;i<96;i++) {
    const p=trial.plan(streams.map((_,j)=>i<32 ? (i+j)%2 : 0),Math.floor(FILE_ACTION_GRID*((i*19)%97)/97));
    assert.throws(()=>trial.plan(p.orders,p.coin));
    const facts=p.quotes.map(({first},j)=>{
      const bits=[(i*7+j)%11<3+j,(i*13+j)%17<11-j];
      const inspected=p.selected===j ? bits[first] : null;
      const draw=Math.floor(FILE_ACTION_GRID*((5*i+3*j)%43)/43);
      const order=[String(first),String(1-first)];
      const chosen=Number(sampleFileAction(order,order[Number(inspected===false)],draw).chosen);
      return {chosen,draw,inspected,hit:bits[chosen]};
    });
    const plan=structuredClone(p);
    p.quotes[0].first^=1;
    const result=trial.settle(facts);
    data.push({mode,plan,facts,result});
    assert.throws(()=>trial.settle(facts));
  }
  assert.throws(()=>trial.plan([0,0,0],1));
}
console.log(JSON.stringify(data));
