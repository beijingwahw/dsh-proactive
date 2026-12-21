import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const dist=process.argv.includes('--dist');
const {FileChangeDomain}=await import(dist?'../dist/index.mjs':'../src/runtime/file-change-domain.ts');
const {compileFileChangeSkill,selectFileEvidencePlan}=await import(dist?'../dist/index.mjs':'../src/runtime/file-change-skill.ts');
const {exportFileTrajectory}=await import(dist?'../dist/index.mjs':'../src/runtime/file-trajectory-bridge.ts');
import {auditHorizonSource} from './evidence-horizon-source.mjs';
const scopes=['a','b'];
export {FileChangeDomain,compileFileChangeSkill,selectFileEvidencePlan,exportFileTrajectory};

let runCount=0;
const version='evidence-horizon.v1';
const bytes=(revision,valid)=>JSON.stringify({schema:'config.v1',revision,unit:'ms',value:valid?42:-1});
// Coverage fixture, not a random sample. The host tape forces observation of B
// in training. During evaluation the same interior draws are used on every arm.
export async function runWindows(dir,a,b,{source,information='value',restart=false,supersede=false,lookahead=version,draw,tenant='test',gap=false,early=false,collect=false,episodes=1,checkpoints=[],mode='full'}={}){
  const root=path.join(dir,String(++runCount));
  fs.mkdirSync(path.join(root,'input'),{recursive:true});
  const put=(scope,revision,valid)=>fs.writeFileSync(path.join(root,'input',scope+'.txt'),bytes(revision,valid));
  for(const s of scopes)put(s,0,true);
  let now=source?1_200_000:1_000_000;
  const calls=[];
  const options={root,tenantId:'test/'+(source?tenant:'training'),scopes,seed:11,mode,objective:'valid-config',forecast:'task-window',
    ...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1'}:{}),
    information:source?information:'none',conditionalMemory:{version:'coupled-task-evidence.v1',halfLifeTasks:4},
    actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'horizon-test.v1',draw(id,stage){
      calls.push([id,stage]);
      return draw?draw(id,stage):stage==='prior'?2**46:source?2**47:2**48-1;
    }},
    ...(source?{skill:source.skill,informationLookahead:lookahead,informationBudget:episodes}:{}),
    ...(collect?{horizonTraining:collect===true?'paired-coverage.v1':collect}:{}),
    ...(restart?{}:{persist:()=>{}}),now:()=>now};
  let domain=new FileChangeDomain(options);
  const phase=source?'eval':'train';
  function recover(){
    const before=domain.snapshot(),count=calls.length;
    domain=new FileChangeDomain(options);
    assert.deepEqual(domain.snapshot(),before);
    assert.equal(calls.length,count);
  }
  for(let i=0;i<b.length;i++){
    const task={id:phase+'-'+i,phase,windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,
      ...(source?{remainingTasks:b.length-i}:{})};
    if(early)now-=100;
    await domain.plan(task);
    if(restart&&(!i||checkpoints.includes(i)))recover();
    now=task.windowEnd;
    if(a[i]!=='?')put('a',i+1,a[i]==='1');
    if(b[i]!=='?')put('b',i+1,b[i]==='1');
    await domain.prepareAction(task.id);
    if(restart&&(!i||checkpoints.includes(i))){
      recover();
      const prepared=domain.snapshot();
      await domain.prepareAction(task.id);
      assert.deepEqual(domain.snapshot(),prepared);
    }
    if(supersede&&!i)put('b',100,false);
    await domain.execute(task.id,'ordinary');
    now=task.deadlineAt;
    const r=domain.settle(task.id);
    if(source){
      assert.deepEqual(r.decision.behaviorProbabilities,r.priorDecision.behaviorProbabilities);
      assert.deepEqual(r.decision.context.actionRandomization,r.priorDecision.context.lockedActionDraw);
      assert.equal(calls.length,2*(i+1));
      const valid=r.decision.chosenModel==='a'?a[i]==='1':b[i]==='1'&&!(supersede&&!i);
      assert.equal(r.verdict.goalAchieved,valid);
    }
    if(restart&&(!i||checkpoints.includes(i)))recover();
    now=task.windowStart+3000+(gap?1:0);
  }
  const snapshot=domain.snapshot(),exported=exportFileTrajectory(snapshot);
  if(!source){
    if(collect===true){
      assert.equal(snapshot.records[0].priorDecision.context.horizonTraining?.preferred,'a');
      assert.equal(snapshot.records[4].priorDecision.context.horizonTraining?.preferred,'b');
      assert.deepEqual(snapshot.records[4].priorDecision.context.horizonTraining.deficits,{a:18,b:24});
    }
    const skill=compileFileChangeSkill(snapshot,{id:'horizon-source',createdAt:now-500,validUntil:now+1_000_000});
    auditHorizonSource(skill,exported);
    return {skill,training:exported};
  }
  const picks=snapshot.records.map(r=>r.decision.chosenModel).join('');
  const queries=snapshot.records.map(r=>r.information.decision.chosenModel);
  const reads=snapshot.records.reduce((n,r)=>n+r.information.attempts,0);
  assert.ok(reads<=episodes);
  const goals=snapshot.records.filter(r=>r.verdict.goalAchieved).length;
  return {snapshot,exported,picks,queries,goals,reads,options};
}
