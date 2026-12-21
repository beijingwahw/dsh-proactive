// Read-only semantic recovery, including pending/missing and unexecuted claims.
// node scripts/replay-file-finite-forecast-guard.mjs <fixtures> <new-report>
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {FileChangeDomain} from '../dist/index.mjs';
const root=path.resolve(process.argv[2]),output=process.argv[3];if(!output||fs.existsSync(output))throw Error('new explicit report required');
const rows=[],hash=x=>crypto.createHash('sha256').update(x).digest('hex');
for(const name of ['persistent-optimism','supported-mechanism','delayed-shift','legacy-optimism','learning-retry','missing-result','unexecuted','recovery-without-reset']){
 const dir=path.join(root,name),file=path.join(dir,'state.json'),raw=fs.readFileSync(file),saved=JSON.parse(raw),options={root:dir,...saved.config};
 for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:()=>{throw Error('recovery consumed new entropy');}};
 const actual=new FileChangeDomain(options).snapshot();assert.deepEqual(actual,saved);assert.equal(hash(fs.readFileSync(file)),hash(raw));
 rows.push({name,records:actual.records.length,claims:actual.finiteClaims?.entries.length??0,status:actual.finiteClaims?.summary.status??'legacy-unmonitored',
  retainedLearning:actual.learner.plasticity.events.length,consumedLearning:actual.learner.plasticity.received.length,
  exactWholeSnapshot:true,originalDiskUnchanged:true,freshEntropyConsumed:false,sha256:hash(raw)});
}
const report={version:'file-finite-forecast-guard-recovery.v1',runtime:process.version,classification:'read-only semantic recovery; no new performance samples',snapshots:rows.length,records:rows.reduce((n,r)=>n+r.records,0),rows,passed:true};
fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify({runtime:report.runtime,snapshots:report.snapshots,records:report.records,passed:true}));
