import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-transfer.ts';
import { FILE_ACTION_GRID as grid, sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
import {RescueAudit,planAudit} from '../../../../src/runtime/file-inspection-audit.ts';
import {collect} from './broker.mjs';
const streams=['a','b','c'].map(k=>k.repeat(16)),protocol='0'.repeat(64);
const dates=[],audits=[],games=[];
for(let a=0;a<=16;a++)for(let b=0;b<=16;b++)for(let k=0;k<=16;k++)
  games.push({a,b,k,value:planAudit(-a,b,k)});
assert.equal(planAudit(-1,5,1).query,false);
assert.equal(planAudit(-1,5,2).query,true);
for(const args of [[-2,1,-1],[0,33,1],[1,0,1],[0,1,1,NaN],[0,.5,1]])assert.throws(()=>planAudit(...args));
for(const mode of modes){
  const trial=new InspectionTrial(prior,mode,streams,protocol);
  for(let i=0;i<96;i++){
    const coin=(grid/4+13*i+(i%7)*Math.floor(grid/7))%grid;
    if(i===64){
      assert.throws(()=>trial.plan([0,0,0],coin));
      const spec=trial.audit();
      const read=({operation,revision,index,stream})=>({operation,revision,qualifies:(index+stream)%3!==0});
      const {proof}=await collect(spec,read,coin);
      const changed=structuredClone(proof);
      changed.decision.choice^=1;
      assert.throws(()=>trial.confirm(changed,coin,read));
      if(proof.steps.length){
        const replay=new RescueAudit(spec.items,spec.method,spec.budget);
        const {answer}=proof.steps[0];
        assert.throws(()=>replay.decide(coin));
        assert.throws(()=>replay.accept({...answer,revision:'wrong'}));
        assert.deepEqual(replay.accept(answer),replay.accept(answer));
        assert.throws(()=>replay.accept({...answer,qualifies:!answer.qualifies}));
        assert.throws(()=>trial.confirm(proof,coin,q=>({...read(q),qualifies:!read(q).qualifies})));
        assert.throws(()=>new RescueAudit([spec.items[0],spec.items[0]],spec.method,16));
      }
      trial.confirm(proof,coin,read);
      audits.push({spec,proof});
      assert.throws(()=>trial.audit());
    }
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
    if(p.decision)p.decision.probabilities.fill(0);
    p.selected=null;
    p.quotes[0].first=1-p.quotes[0].first;
    assert.throws(()=>trial.settle(facts.slice(1)));
    assert.throws(()=>trial.settle([{...facts[0],draw:grid},...facts.slice(1)]));
    dates.push({plan:saved,facts,state:trial.settle(facts)});
    assert.throws(()=>trial.settle(facts));
  }
  assert.throws(()=>trial.plan([0,0,0],0));
}
assert.ok(audits.some(x=>x.proof.steps.length>0));
console.log(JSON.stringify({modes,dates,audits,games,protocol,streams}));
