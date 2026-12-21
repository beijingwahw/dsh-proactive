import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import * as api from '../dist/index.mjs';
import * as prior from '../.verifier-tmp/evidence-upgrade-batch63/dist/index.mjs';
import {auditFileFiniteControlState} from './lib/file-finite-control-audit.mjs';
const base=path.resolve('benchmarks/proactive/evidence-upgrade/phase3-batch61'),output=process.argv[2];assert.ok(output&&!fs.existsSync(output));
assert.deepEqual(Object.keys(api).sort(),Object.keys(prior).sort());
const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
const noDraw=()=>{throw Error('recovery requested new entropy');},states=[],releases=[];
for(const fixture of ['fixtures-source-v6','fixtures-node22-v2','fixtures-node24-v2'])for(const file of walk(path.join(base,fixture)).filter(f=>path.basename(f)==='state.json')){
 const bytes=fs.readFileSync(file),s=JSON.parse(bytes);if(s.version!=='file-change-domain.v1')continue;
 const options={...s.config,root:path.dirname(file),now:()=>400000};for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:noDraw};
 const d=new api.FileChangeDomain(options);assert.deepEqual(d.snapshot(),s);assert.deepEqual(fs.readFileSync(file),bytes);
 if(s.records.length)auditFileFiniteControlState(s);
 if(s.config.finiteEvidence.version==='file-finite-policy.v6')assert.throws(()=>new prior.FileChangeDomain(options));else assert.deepEqual(new prior.FileChangeDomain(options).snapshot(),s);
 assert.deepEqual(fs.readFileSync(file),bytes);states.push({file:path.relative(base,file),records:s.records.length,stateEqual:true,bytesUnchanged:true,expiredProfileRecovered:s.config.finiteEvidence.version==='file-finite-policy.v6'});
}
for(const fixture of ['fixtures-source-v6','fixtures-node22-v2','fixtures-node24-v2'])for(const optionsFile of walk(path.join(base,fixture)).filter(f=>path.basename(f)==='release-recovery-options.json')){
 const options=JSON.parse(fs.readFileSync(optionsFile)),root=path.join(path.dirname(optionsFile),'release'),file=path.join(root,'release.json'),bytes=fs.readFileSync(file),s=JSON.parse(bytes);
 const c=new api.FileFiniteReleaseController({...options,root,now:()=>400000,actionDraw:noDraw});assert.deepEqual(c.snapshot(),s);assert.deepEqual(fs.readFileSync(file),bytes);releases.push({root:path.relative(base,root),stateEqual:true,bytesUnchanged:true});
}
const report={node:process.version,version:'file-process-cost-recovery.v1',states,releases,records:states.reduce((n,r)=>n+r.records,0),exportsUnchanged:Object.keys(api).length,oldReaderRejectsV6:true,passed:true};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({states:states.length,records:report.records,releases:releases.length,exportsUnchanged:report.exportsUnchanged,passed:true}));
