// node scripts/replay-file-finite-diagnostic.mjs <fixtures> <new-output.json>
// Read-only exact state recovery, including unknown diagnostic result.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {FileChangeDomain} from '../dist/index.mjs';
const root=path.resolve(process.argv[2]),output=process.argv[3];if(!output||fs.existsSync(output))throw Error('new report path required');
const rows=[];
for(const name of ['full','frozen','legacy','learning-retry','query-reconcile','unknown-query','zero-budget','tamper-base']){
 const dir=path.join(root,name),file=path.join(dir,'state.json'),raw=fs.readFileSync(file),saved=JSON.parse(raw),options={root:dir,...saved.config};
 for(const key of ['actionEntropy','informationEntropy','finiteFeedbackEntropy'])if(options[key])options[key]={...options[key],draw:()=>{throw Error('recovery consumed entropy');}};
 const domain=new FileChangeDomain(options),actual=domain.snapshot();assert.deepEqual(actual,saved);assert.deepEqual(fs.readFileSync(file),raw);
 rows.push({name,records:actual.records.length,diagnosticAllowance:domain.finiteDiagnosticAllowance()??null,exactWholeSnapshot:true,originalDiskUnchanged:true,freshEntropyConsumed:false,sha256:crypto.createHash('sha256').update(raw).digest('hex')});
}
const report={version:'file-finite-diagnostic-recovery.v1',node:process.version,snapshots:rows.length,records:rows.reduce((n,r)=>n+r.records,0),rows,passed:true};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({node:report.node,snapshots:report.snapshots,records:report.records,passed:true}));
