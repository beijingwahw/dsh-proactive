// Read overlays only: immutable native artifacts are never rewritten.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {read,auditLifecycleMeasuredArm,lifecycleFailureLiability} from './lib/file-finite-lifecycle-audit.mjs';
const [studyArg,output]=process.argv.slice(2),study=path.resolve(studyArg);assert.ok(output&&!fs.existsSync(output));
const id='full',root=path.join(study,'arms',id),dir=path.join(root,id),budgetPath=path.join(study,'budgets',id,'budget.json'),budget=read(budgetPath),statePath=path.join(dir,'state.json');
const nativeRead=fs.readFileSync,results=[];
function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.stack?.slice(0,1500)});}}
function overlay(changes,fn){const map=new Map(changes.map(([f,data])=>[path.resolve(f),typeof data==='string'?data:JSON.stringify(data)]));fs.readFileSync=function(f,options){const value=typeof f==='string'?map.get(path.resolve(f)):undefined;if(value===undefined)return nativeRead.call(fs,f,options);return typeof options==='string'||options?.encoding?value:Buffer.from(value);};try{return fn();}finally{fs.readFileSync=nativeRead;}}
const fault=(name,changes)=>test(name,()=>overlay(changes(),()=>assert.throws(()=>auditLifecycleMeasuredArm(study,id))));
test('original native artifacts are semantically accepted',()=>{const r=auditLifecycleMeasuredArm(study,id);assert.equal(r.run.evaluationGoals,15);assert.equal(r.consumer.events,80);});
fault('changed physical business bytes fail even with the original success receipt',()=>{const s=read(statePath),r=s.records.find(r=>r.execution);return [[path.join(dir,'artifacts',r.operationId+'.json'),'{"changed":true}']];});
fault('settlement cannot substitute a newly computed original forecast',()=>{const s=read(statePath),r=s.records.find(r=>r.execution);r.decision.predictions[r.decision.chosenModel]=.123;return [[statePath,s]];});
fault('consumer cannot count operational completion as a failed goal becoming success',()=>{const file=path.join(dir,'consumer.json'),c=read(file);c.goals.find(g=>!g.goalAchieved).goalAchieved=true;return [[file,c]];});
fault('known raw OS cost cannot be reduced through a saved aggregate',()=>{const b=read(budgetPath);b.attempts[0].process.cpuMs=0;return [[budgetPath,b]];});
fault('both study and budget cannot retroactively enlarge the fixed cap',()=>{const file=path.join(study,'study.json'),p=read(file),b=read(budgetPath);p.limits.credits=999;b.limits.credits=999;return [[file,p],[budgetPath,b]];});
fault('another sampling tape cannot be substituted for the registered study',()=>{const file=path.join(root,'registered-plan.json'),p=read(file);p.tasks[0].actionDraws[0].prior++;return [[file,p]];});
fault('a claimed completion cannot replace the actual root process',()=>{const file=path.join(root,'lifecycle-completion.json'),p=read(file);p.pid++;return [[file,p]];});
test('invalid semantic outcome still retains measured process cost and business cap',()=>{const x=lifecycleFailureLiability(study,id);assert.ok(x.knownProcessExpense>0);assert.equal(x.unverifiedBusinessReserve.tariff,54);assert.equal(x.retryAuthorized,false);assert.ok(Math.abs(x.conservativeLiability-x.knownProcessExpense-54)<1e-9);});
const report={version:'file-lifecycle-score-faults.v1',results,readOnlyOverlays:true,passed:results.every(r=>r.passed)};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:results.length,passed:report.passed}));if(!report.passed)process.exitCode=1;
