import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import * as api from '../dist/index.mjs';
import {referenceGeneration,relativeClose} from './lib/finite-generation-reference.mjs';
const base=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch60'),output=process.argv[2];assert.ok(output&&!fs.existsSync(output));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f)),walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
const files=walk(base),states=[],releases=[],noEntropy=()=>{throw Error('recovery requested fresh entropy');};
for(const file of files.filter(f=>path.basename(f)==='state.json')){
 const bytes=fs.readFileSync(file),s=JSON.parse(bytes);if(s.version!=='file-change-domain.v1')continue;
 const options={...s.config,root:path.dirname(file),now:()=>Math.max(310000,s.records.at(-1)?.observation?.at??0)};
 for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:noEntropy};
 if(s.skill)options.skill=s.skill;
 const d=new api.FileChangeDomain(options);assert.deepEqual(d.snapshot(),s);assert.deepEqual(fs.readFileSync(file),bytes);
 if(s.finiteEvidence&&s.config.mode==='full'){const independent=referenceGeneration(s);independent.weights.forEach((v,i)=>relativeClose(v,s.finiteEvidence.model.weights[i]));assert.deepEqual(independent.events,s.finiteEvidence.model.events);}
 states.push({file:path.relative(base,file),records:s.records.length,policyOutbox:s.decisions.policyOutbox.length,acknowledged:s.outcomeDelivery?.acknowledged.length??0,fullStateEqual:true,bytesUnchanged:true,sha256:hash(bytes)});
}
for(const file of files.filter(f=>path.basename(f)==='release.json')){
 const bytes=fs.readFileSync(file),s=JSON.parse(bytes);if(s.version!=='file-finite-release.v1')continue;
 const fixtureRoot=path.dirname(path.dirname(file)),saved=path.join(fixtureRoot,'delivery-recovery-options.json');
 const options=fs.existsSync(saved)?read(saved).options:{root:path.dirname(file),programs:Object.values(read(path.join(fixtureRoot,'plan.json')).programs),initialPolicyId:s.initialPolicyId,limits:s.limits};
 const c=new api.FileFiniteReleaseController({...options,now:()=>310000,actionDraw:noEntropy});assert.deepEqual(c.snapshot(),s);
 for(const run of s.runs){const stateFile=path.join(path.dirname(file),'run-'+hash(JSON.stringify(run.id)),'state.json');const before=fs.readFileSync(stateFile);await c.withRun(run.id,d=>assert.deepEqual(d.snapshot(),JSON.parse(before)));assert.deepEqual(fs.readFileSync(stateFile),before);}
 assert.deepEqual(fs.readFileSync(file),bytes);releases.push({file:path.relative(base,file),runs:s.runs.length,additions:s.additions?.length??0,fullStateEqual:true,bytesUnchanged:true,sha256:hash(bytes)});
}
const report={node:process.version,states,records:states.reduce((n,r)=>n+r.records,0),releases,queued:states.reduce((n,r)=>n+r.policyOutbox,0),acknowledged:states.reduce((n,r)=>n+r.acknowledged,0),passed:true};fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({node:report.node,states:states.length,records:report.records,releases:releases.length,queued:report.queued,acknowledged:report.acknowledged,passed:true}));
