import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import * as api from '../dist/index.mjs';
const base=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch55'),output=process.argv[2];assert.ok(output&&!fs.existsSync(output));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),read=f=>JSON.parse(fs.readFileSync(f)),walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]),rows=[];
for(const file of walk(base).filter(f=>path.basename(f)==='evolver.json')){
 const root=path.dirname(file),bytes=fs.readFileSync(file),saved=JSON.parse(bytes),plan=read(path.join(root,'plan.json')),options=read(path.join(root,'delivery-recovery-options.json')).options;
 const c=new api.FileFiniteReleaseController({...options,now:()=>310000,actionDraw:()=>{throw Error('recovery requested entropy');}});
 const provider=new api.FileFiniteGoalEvidenceProvider({admission:root,promotion:root+'-promotion'},{now:()=>310000});
 const e=new api.PolicyEvolver({requireOutcomeProvenance:true,goalEvidence:provider,...c.deploymentPorts(),persistPath:file},plan.programs.baseline.policy);
 assert.deepEqual(e.getStatus().canary,saved.canary);assert.equal(saved.canary.samples,2);assert.equal(saved.canary.status,'active');assert.equal(e.getStatus().stablePolicy.id,'baseline');assert.deepEqual(e.goalEvidenceHistory(),saved.goalAudits);assert.deepEqual([...e.operationalEvents],saved.operationalEvents);
 const run=c.snapshot().runs.find(r=>r.outcomeDelivery&&r.id==='delivery-live'),state=read(path.join(options.root,'run-'+hash(JSON.stringify(run.id)),'state.json'));
 assert.deepEqual(saved.operationalEvents.map(([id])=>id).sort(),state.records.filter(r=>r.execution).map(r=>r.decision.id).sort());assert.equal(state.decisions.policyOutbox.length,0);assert.equal(state.outcomeDelivery.acknowledged.length,8);
 assert.deepEqual(fs.readFileSync(file),bytes);rows.push({file:path.relative(base,file),samples:2,acknowledged:8,actualPolicy:'candidate',stablePolicy:'baseline',promoted:false,consumerEventIdentitiesEqual:true,goalCertificatesRevalidated:true,bytesUnchanged:true,sha256:hash(bytes)});
}
assert.equal(rows.length,5);fs.writeFileSync(output,JSON.stringify({node:process.version,rows,passed:true},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({node:process.version,consumers:rows.length,events:rows.length*2,passed:true}));
