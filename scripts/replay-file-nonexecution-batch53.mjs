import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';
import * as api from '../dist/index.mjs';
import {referenceGeneration,relativeClose} from './lib/finite-generation-reference.mjs';
const base='benchmarks/proactive/evidence-upgrade/phase3-batch53',output=process.argv[2];assert.ok(output&&!fs.existsSync(output));
const read=p=>JSON.parse(fs.readFileSync(p)),hash=b=>crypto.createHash('sha256').update(b).digest('hex'),budgets=[],states=[];
const dirs=['fixtures-source','fixtures-built-node22','before-fixtures'].flatMap(parent=>fs.readdirSync(path.join(base,parent),{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>path.join(base,parent,e.name,'budget')));
dirs.push('benchmarks/proactive/evidence-upgrade/phase3-batch50/native-generations-v1-budget');
for(const dir of dirs){const file=path.join(dir,'budget.json'),bytes=fs.readFileSync(file),expected=JSON.parse(bytes),b=api.FileCollectionBudget.open(dir);assert.deepEqual(b.snapshot(),expected);
 for(const a of expected.attempts)if(a.state!=='reserved')assert.throws(()=>b.claimLaunch(a.id));
 assert.deepEqual(fs.readFileSync(file),bytes);budgets.push({root:path.resolve(dir),attempts:expected.attempts.length,liability:b.liability(),fullStateEqual:true,bytesUnchanged:true});
}
const root=path.resolve(base,'native-generations-v2'),releaseRoot=path.join(root,'release'),file=path.join(releaseRoot,'release.json'),bytes=fs.readFileSync(file),saved=JSON.parse(bytes);
const c=new api.FileFiniteReleaseController({root:releaseRoot,programs:['baseline','parent'].map(n=>read(path.join(root,n+'-program.json'))),initialPolicyId:saved.initialPolicyId,limits:saved.limits,actionDraw:()=>{throw Error('restore requested fresh entropy');}});
assert.deepEqual(c.snapshot(),saved);
async function replay(dir,runId){const file=path.join(dir,'state.json'),before=fs.readFileSync(file),s=JSON.parse(before);let restored;
 if(runId)restored=await c.withRun(runId,d=>d.snapshot());
 else{const options={...s.config,root:dir};for(const k of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[k])options[k]={...options[k],draw:()=>{throw Error('restore requested entropy');}};restored=new api.FileChangeDomain(options).snapshot();}
 assert.deepEqual(restored,s);assert.deepEqual(fs.readFileSync(file),before);
 if(s.config.mode==='full'){const r=referenceGeneration(s);r.weights.forEach((w,i)=>relativeClose(w,s.finiteEvidence.model.weights[i]));assert.deepEqual(r.events,s.finiteEvidence.model.events);}
 states.push({root:dir,records:s.records.length,fullStateEqual:true,bytesUnchanged:true,sha256:hash(before)});
}
await replay(path.join(root,'source'));
for(const r of saved.runs)await replay(path.join(releaseRoot,'run-'+hash(JSON.stringify(r.id))),r.id);
assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(saved.activeId,'baseline');assert.equal(saved.revisions.length,0);
const report={node:process.version,budgets,states,records:states.reduce((n,s)=>n+s.records,0),releases:1,additions:saved.additions.length,passed:true};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({node:report.node,budgets:budgets.length,states:states.length,records:report.records,passed:true}));
