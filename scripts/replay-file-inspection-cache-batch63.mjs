import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import * as api from '../dist/index.mjs';import * as prior from '../.verifier-tmp/evidence-upgrade-batch64/dist/index.mjs';
import {auditFileInspectionCache} from '../src/runtime/finite-evidence-audit/file-inspection-cache-audit.mjs';
import {auditFileFiniteControlState} from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';
const base=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch63'),output=process.argv[2];assert.ok(output&&!fs.existsSync(output));assert.deepEqual(Object.keys(api).sort(),Object.keys(prior).sort());
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
const noDraw=()=>{throw Error('recovery requested new entropy');},states=[],releases=[];
for(const fixture of ['fixtures-source-v4','fixtures-node22','fixtures-node24'])for(const file of walk(path.join(base,fixture)).filter(f=>path.basename(f)==='state.json')){
 const bytes=fs.readFileSync(file),s=JSON.parse(bytes);if(s.version!=='file-change-domain.v1')continue;
 const options={...s.config,root:path.dirname(file),now:()=>200000000};for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:noDraw};
 const d=new api.FileChangeDomain(options);assert.deepEqual(d.snapshot(),s);assert.deepEqual(fs.readFileSync(file),bytes);auditFileInspectionCache(s);if(s.config.finiteEvidence&&s.records.length)auditFileFiniteControlState(s);
 assert.throws(()=>new prior.FileChangeDomain(options));assert.deepEqual(fs.readFileSync(file),bytes);
 states.push({file:path.relative(base,file),records:s.records.length,cacheEvents:s.inspectionCache.appliedOperationIds.length,hits:s.inspectionCache.hits,stateEqual:true,bytesUnchanged:true,oldReaderRejected:true});
}
for(const fixture of ['fixtures-source-v4','fixtures-node22','fixtures-node24'])for(const optionsFile of walk(path.join(base,fixture)).filter(f=>path.basename(f)==='release-recovery-options.json')){
 const options=JSON.parse(fs.readFileSync(optionsFile)),root=path.join(path.dirname(optionsFile),'release'),file=path.join(root,'release.json'),bytes=fs.readFileSync(file),s=JSON.parse(bytes);
 const c=new api.FileFiniteReleaseController({...options,root,now:()=>200000000,actionDraw:noDraw});assert.deepEqual(c.snapshot(),s);assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:path.relative(base,root),stateEqual:true,bytesUnchanged:true});
}
const report={version:'file-inspection-cache-recovery.v1',node:process.version,states,releases,records:states.reduce((n,r)=>n+r.records,0),exportsUnchanged:Object.keys(api).length,passed:true};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({states:states.length,records:report.records,releases:releases.length,exportsUnchanged:report.exportsUnchanged,passed:true}));
