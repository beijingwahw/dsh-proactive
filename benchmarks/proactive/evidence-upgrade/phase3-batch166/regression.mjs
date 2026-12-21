import { InspectionTrial, modes } from '../../../../src/runtime/file-inspection-renewal-trial.ts';
import { FILE_ACTION_GRID as grid, sampleFileAction } from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
import {FutureInspection,splitEvidence} from '../../../../src/runtime/file-inspection-value.ts';
import {collect} from './broker.mjs';
const streams=['a','b','c'].map(k=>k.repeat(16)),protocol='0'.repeat(64);
const dates=[],audits=[];
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6, [a,b].join(' vs '));
const cells=[.34,.06,.32].map(x=>[.5-x,x,x,.5-x]);
const weights=[[.499999999,.499999999,.000000002],[.000000001,.000000001,.999999998]];
const items=[0,1].map(i=>({stream:0,role:0,hit:false,index:i+48,revision:String(i).repeat(64),operation:'op1.'+String(i).repeat(64)}));
const model={items,weights,cells,budget:2,horizon:32,method:'lookahead'};
const greedy=new FutureInspection({...model,method:'greedy'});
near(greedy.status().choices[0].gain,-.4);
assert.equal(greedy.status().next,null);
for(const pass of [true,false]){
  const review=new FutureInspection(model);
  const root=review.status();
  near(root.choices[0].gain,.2722048);
  assert.deepEqual(root.next,items[0]);
  assert.throws(()=>review.posterior());
  const s=review.accept({...root.next,qualifies:pass});
  assert.deepEqual(s.next,pass?items[1]:null);
  if(pass)review.accept({...s.next,qualifies:true});
  assert.equal(review.decide(0).choice,pass?0:1);
}
const outcome=splitEvidence([[.1,.2,.2,.5],[.6,.2,.1,.1]],[3/11,8/11],items[0]);
near(outcome.pass[0],.5);
near(outcome.pass[1],.5);
for(const v of [{weights:[[1]]},{cells:[]},{method:'x'},{items:[items[0],items[0]]},{horizon:31},{budget:3}]){
  assert.throws(()=>new FutureInspection({...model,...v}));
}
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
        const replay=new FutureInspection(spec);
        const {answer}=proof.steps[0];
        assert.throws(()=>replay.decide(coin));
        assert.throws(()=>replay.accept({...answer,revision:'wrong'}));
        assert.deepEqual(replay.accept(answer),replay.accept(answer));
        assert.throws(()=>replay.accept({...answer,qualifies:!answer.qualifies}));
        assert.throws(()=>trial.confirm(proof,coin,q=>({...read(q),qualifies:!read(q).qualifies})));
        assert.throws(()=>new FutureInspection({...spec,items:[spec.items[0],spec.items[0]]}));
      }
      trial.confirm(proof,coin,read);
      audits.push({spec,proof});
      assert.throws(()=>trial.audit());
    }
    let witness=null;
    const request=trial.offer();
    if(request){
      assert.deepEqual(trial.offer(),request);
      if(request.next){
        const {revision,operation,index,stream}=request.next;
        witness={revision,operation,qualifies:(index+stream)%3!==0};
        assert.throws(()=>trial.plan([0,0,0],coin));
        assert.throws(()=>trial.accept({...witness,operation:'wrong'}));
        trial.accept(witness);
        trial.accept(witness);
        assert.throws(()=>trial.accept({...witness,qualifies:!witness.qualifies}));
      }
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
    dates.push({request,witness,plan:saved,facts,state:trial.settle(facts)});
    assert.throws(()=>trial.settle(facts));
  }
  assert.throws(()=>trial.plan([0,0,0],0));
}
assert.ok(audits.some(x=>x.proof.steps.length>0));
console.log(JSON.stringify({modes,dates,audits,protocol,streams}));
