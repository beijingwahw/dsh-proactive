import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import * as api from '../dist/index.mjs';
import {read,hash,auditLifecycleArm} from './lib/file-finite-lifecycle-audit.mjs';
const [output]=process.argv.slice(2),study=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch57/native-lifecycle-v1');assert.ok(output&&!fs.existsSync(output));
const protocol=read(path.join(study,'study.json')),runs=[],noDraw=()=>{throw Error('recovery requested fresh randomness');};
for(const {id}of protocol.plan.protocol.cases){
 const root=path.join(study,'arms',id),dir=path.join(root,id),file=path.join(dir,'state.json'),before=fs.readFileSync(file),s=JSON.parse(before);
 const options={...s.config,root:dir};for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:noDraw};
 const d=new api.FileChangeDomain(options);assert.deepEqual(d.snapshot(),s);assert.deepEqual(fs.readFileSync(file),before);
 assert.equal(s.decisions.policyOutbox.length,0);const proof=auditLifecycleArm(root,id);
 const budgetRoot=path.join(study,'budgets',id),bf=path.join(budgetRoot,'budget.json'),bb=fs.readFileSync(bf),bs=JSON.parse(bb);
 const budget=new api.FileCollectionBudget({root:budgetRoot,tenantId:bs.tenantId,limits:bs.limits});assert.deepEqual(budget.snapshot(),bs);assert.deepEqual(fs.readFileSync(bf),bb);
 assert.equal(budget.snapshot().attempts[0].state,'closed');assert.throws(()=>budget.claimLaunch('lifecycle'));assert.deepEqual(fs.readFileSync(bf),bb);
 runs.push({id,records:s.records.length,events:s.decisions.sequence,consumer:proof.consumer,fullStateEqual:true,bytesUnchanged:true,launchReplayRejected:true,stateSha256:hash(before),budgetSha256:hash(bb)});
}
const report={version:'file-lifecycle-recovery.v1',node:process.version,runs,records:runs.reduce((n,r)=>n+r.records,0),events:runs.reduce((n,r)=>n+r.events,0),passed:true};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({node:process.version,runs:runs.length,records:report.records,events:report.events,passed:true}));
