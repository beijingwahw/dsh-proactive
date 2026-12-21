// Post-hoc falsification example. Same inputs and query schedule. Change a
// single post-purchase draw in both arms, replay via the bundled host.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const key='b74f9ba977d5f09f';
const inputs=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url)));
const {values,draws}=inputs.cases.find(c=>c.key===key);
assert.equal(draws[18][1],274407405509417);
assert.deepEqual(values[18],[820,820]);
const outcomes={};
for(const arm of ['stopping','no-query']){
  const {state}=JSON.parse(gunzipSync(readFileSync(new URL('./traces/'+key+'-'+arm+'.json.gz',import.meta.url))));
  const root=mkdtempSync(join(tmpdir(),'b109-witness-'));
  try {
    mkdirSync(join(root,'input'));
    let at=10000;
    function write(i){
      for(const [j,s] of state.config.scopes.entries()){
        writeFileSync(join(root,'input',s+'.txt'),JSON.stringify({
          schema:'config.v1',revision:i,value:i?values[i-1][j]:1,unit:'ms'}));
      }
    }
    write(0);
    const d=new FileChangeDomain({...state.config,root,now:()=>at,
      actionEntropy:{...state.config.actionEntropy,draw:(id,stage)=>{
        const j=Number(id.slice(7));
        return j===18&&stage==='action'?2**47:draws[j][Number(stage==='action')];
      }}});
    let actual=0,alternative=0,reads=0;
    const choices=[],goals=[];
    for(const [i,r] of state.records.entries()){
      at=r.task.windowStart;
      const p=await d.plan(r.task);
      assert.equal(p.information.decision.chosenModel,r.information.decision.chosenModel);
      at=r.task.windowEnd;write(i+1);
      await d.prepareAction(r.task.id);
      await d.execute(r.task.id,i%2?'prospective':'ordinary');
      const z=d.settle(r.task.id);
      reads+=z.information.attempts;
      const chosen=Number(z.decision.chosenModel.slice(1)),v=values[i][chosen];
      assert.equal(z.verdict.goalAchieved,v>=0&&v<=1000);
      if(i<=18){
        assert.deepEqual(z.decision.predictions,r.decision.predictions);
        assert.deepEqual(z.decision.behaviorProbabilities,r.decision.behaviorProbabilities);
        if(i<18)assert.equal(z.decision.chosenModel,r.decision.chosenModel);
      }
      if(i>=8){actual+=Number(r.verdict.goalAchieved);alternative+=Number(z.verdict.goalAchieved);}
      if(i>=18){choices.push(chosen);goals.push(Number(z.verdict.goalAchieved));}
    }
    assert.equal(reads,arm==='stopping'?1:0);
    outcomes[arm]={actual,alternative,choices,goals};
  } finally {
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
assert.deepEqual(outcomes.stopping.choices,[0,0,0,0,0,0]);
assert.deepEqual(outcomes['no-query'].choices,[0,1,0,1,1,1]);
assert.equal(outcomes.stopping.actual-outcomes['no-query'].actual,2);
assert.equal(outcomes.stopping.alternative-outcomes['no-query'].alternative,-1);
console.log(JSON.stringify(outcomes));
