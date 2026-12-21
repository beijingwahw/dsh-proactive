import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {FileChangeDomain}=await import(process.argv.includes('--dist')?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-history-signal-'));
try{
  const input=path.join(root,'input');
  fs.mkdirSync(input);
  const scopes=['a','b'];
  for(const s of scopes)fs.writeFileSync(path.join(input,s+'.txt'),'base');
  let now=10000;
  const options={root,scopes,tenantId:'history-signal',mode:'frozen',seed:1,objective:'change',forecast:'task-window',
    information:'none',trainingInformation:'none',actionSampling:'epsilon-uniform-48.v1',byteChangeModel:'lagged-pair.v1',now:()=>now,
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'regression',draw:()=>2**47}};
  const d=new FileChangeDomain(options);
  let previous=null,trainingWindows;
  for(let i=0;i<4;i++){
    const id='task'+i,start=now,task={id,phase:i<2?'train':'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000};
    const prior=await d.plan(task),joint=prior.decision.context.windowForecast.joint;
    assert.deepEqual(joint.source,previous);
    if(i===2)trainingWindows=joint.windowIds;
    if(i===3)assert.deepEqual(joint.windowIds,trainingWindows);
    now=task.windowEnd;
    if(i===0){
      fs.writeFileSync(path.join(input,'b.txt'),'closed-source');
      const closed=d.closeUnexecuted(id,'no business execution');
      assert.equal(closed.verdict.goalAchieved,null);
      assert.equal(closed.verdict.changed.b,true);
    }else{
      if(i===2)fs.writeFileSync(path.join(input,'b.txt'),'new revision');
      await d.execute(id,i%2?'ordinary':'prospective');
      const settled=d.settle(id);
      previous={taskId:id,decisionId:settled.decision.id,observedAt:settled.observation.at,active:i===2};
      if(i===2)assert.equal(settled.verdict.goalAchieved,false);
    }
    now=start+3000;
  }
  const recover={...options,actionEntropy:{...options.actionEntropy,draw(){throw Error('recovery sampled a new action');}}};
  assert.deepEqual(new FileChangeDomain(recover).snapshot(),d.snapshot());
  const file=path.join(root,'state.json'),state=JSON.parse(fs.readFileSync(file));
  const prior=state.records.at(-1).priorDecision;
  prior.context.windowForecast.joint.source.decisionId=state.records[2].priorDecision.id;
  const forged=JSON.stringify(state);
  fs.writeFileSync(file,forged);
  assert.throws(()=>new FileChangeDomain(recover));
  assert.equal(fs.readFileSync(file,'utf8'),forged);
  console.log(JSON.stringify({closedPredecessor:'unavailable',settledNoChanges:'quiet',failedChosenGoalOtherScopeChanged:'active',frozenWindowCount:trainingWindows.length,forgedPredecessorRejected:true}));
}finally{fs.rmSync(root,{recursive:true,force:true});}
