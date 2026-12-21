// node --import tsx scripts/verify-file-adaptive-multitrace.mjs
// Pre-registered multi-trajectory control. Each trajectory is scored from raw
// observations and independently checked goal semantics. No learner score is
// trusted as an outcome.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FileChangeDomain} from '../src/runtime/file-change-domain.ts';
import {compileFileChangeSkill} from '../src/runtime/file-change-skill.ts';
import {acceptsFileConfiguration} from '../src/runtime/file-change-contract.ts';

const scopes=['s0','s1'], sourceTasks=12, targetTasks=16, base=1000000, step=3000;
const actionEntropy={method:'host-uniform-48.v1',sourceId:'adaptive-multitrace.v1',draw:(id,stage)=>{
  const i=Number(id.match(/-(\d+)$/)?.[1]??0), salt=stage==='action'?2246822519:3266489917;
  const x=(Math.imul(i+1,2654435761)+salt)>>>0; return (Math.imul(x^(x>>>16),2246822519)>>>0)*65536+((x^(x>>>13))&0xffff);
}};
const input=(root)=>{fs.mkdirSync(path.join(root,'input'),{recursive:true});for(const s of scopes)fs.writeFileSync(path.join(root,'input',`${s}.txt`),JSON.stringify({schema:'config.v1',revision:0,value:1,unit:'ms'}));};
const write=(root,revision,valid)=>{for(let i=0;i<2;i++)fs.writeFileSync(path.join(root,'input',`${scopes[i]}.txt`),JSON.stringify({schema:'config.v1',revision,value:valid[i]?42+i:-1,unit:'ms'}));};
const opts=(root,tenant,now,skill)=>({root,scopes,tenantId:tenant,seed:8127,mode:'adaptive',objective:'valid-config',forecast:'task-window',information:'none',conditionalMemory:{version:'discounted-task-evidence.v1',halfLifeTasks:4},actionSampling:'epsilon-uniform-48.v1',actionEntropy,...skill?{skill}:{},now:()=>now.value});
async function task(domain,root,id,index,now,valid){const start=now.value;const t={id:`${id}-eval-${index}`,phase:'eval',windowStart:start,windowEnd:start+1000,deadlineAt:start+2000};await domain.plan(t);now.value=t.windowEnd;write(root,index+1,valid);await domain.prepareAction(t.id);await domain.execute(t.id,'ordinary');now.value=t.deadlineAt;const r=domain.settle(t.id);assert.equal(typeof r.verdict.goalAchieved,'boolean');return r;}
function score(rows,schedule){let n=0;for(const [i,r] of rows.entries()){const bytes=r.observation.files[r.decision.chosenModel],y=Boolean(schedule[i][scopes.indexOf(r.decision.chosenModel)]&&acceptsFileConfiguration(bytes));assert.equal(r.verdict.goalAchieved,y);n+=Number(y);}return n;}
async function main(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'adaptive-multitrace-'));try{
  const sourceRoot=path.join(root,'source');input(sourceRoot);const now={value:base};const source=new FileChangeDomain({...opts(sourceRoot,'adaptive-multitrace/source',now),mode:'full',information:'always'});
  for(let i=0;i<sourceTasks;i++){now.value=base+i*step;const t={id:`source-train-${i}`,phase:'train',windowStart:now.value,windowEnd:now.value+1000,deadlineAt:now.value+2000};await source.plan(t);now.value=t.windowEnd;write(sourceRoot,i+1,[true,false]);await source.prepareAction(t.id);await source.execute(t.id,'ordinary');now.value=t.deadlineAt;source.settle(t.id);}
  const skill=compileFileChangeSkill(source.snapshot(),{id:'adaptive-multitrace-skill',createdAt:now.value+100,validUntil:now.value+1e9});
  const schedules={stable:Array.from({length:targetTasks},()=>[true,false]),reverse:Array.from({length:targetTasks},()=>[false,true]),late:Array.from({length:targetTasks},(_,i)=>i<8?[true,false]:[false,true])};
  const runs=[];for(const [name,schedule] of Object.entries(schedules)){const dir=path.join(root,name);input(dir);const clock={value:base+sourceTasks*step+500};const domain=new FileChangeDomain(opts(dir,`adaptive-multitrace/${name}`,clock,skill));const rows=[];for(let i=0;i<targetTasks;i++){rows.push(await task(domain,dir,name,i,clock,schedule[i]));clock.value=rows.at(-1).observation.at+1000;}runs.push({name,goals:score(rows,schedule),gate:domain.learner.snapshot().adaptiveRegime});}
  assert.equal(runs.find(r=>r.name==='stable').gate.active,false);assert.equal(runs.find(r=>r.name==='reverse').gate.active,true);
  console.log(JSON.stringify({suite:'file-adaptive-multitrace',version:'adaptive-regime.v1',trajectories:runs,limitations:['Three pre-registered local trajectories, not a population estimate.','No automatic promotion or causal superiority claim.']},null,2));
}finally{fs.rmSync(root,{recursive:true,force:true});}}
main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
