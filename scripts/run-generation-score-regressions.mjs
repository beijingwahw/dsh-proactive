import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
const [rootArg,outArg]=process.argv.slice(2),root=path.resolve(rootArg??''),out=path.resolve(outArg??'');assert.ok(rootArg&&outArg&&!fs.existsSync(out));fs.mkdirSync(out,{recursive:true});
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const snapshot=dir=>Object.fromEntries(fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const p=path.join(dir,e.name);return e.isDirectory()?Object.entries(snapshot(p)):[[p,hash(fs.readFileSync(p))]];}));
const before=snapshot(root);
const worker=String.raw`
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
const [kind,root,output]=process.argv.slice(1),read=fs.readFileSync;
const stateFile=path.join(root,'source/state.json'),state=JSON.parse(read(stateFile)),setup=JSON.parse(read(root+'.protocol.json'));
let target,value;
if(kind==='artifact'){target=path.join(root,'source/artifacts',state.records[1].operationId+'.json');value=JSON.parse(read(target));value.scope='forged';}
if(kind==='forecast'){target=stateFile;value=state;value.records[1].decision.predictions.s0=.123;}
if(kind==='unknown-probability'){target=stateFile;value=state;value.records[0].information.decision.behaviorProbabilities=null;}
if(kind==='world-posterior'){target=stateFile;value=state;value.finiteEvidence.model.weights=[.5,.5];}
if(kind==='process-cost'){target=path.join(root,'costs/source/report.json');value=JSON.parse(read(target));value.measurement.cpuMs+=1;}
if(kind==='prior-failure-cost'){target=path.join(setup.collection.budgetRoot,'budget.json');value=JSON.parse(read(target));value.attempts[0].process.cpuMs=0;}
if(kind==='lineage'){target=path.join(root,'successor-program.json');value=JSON.parse(read(target));value.sourceRun.program.digest='b'.repeat(64);}
fs.readFileSync=(file,...args)=>{
 if(typeof file==='string'){
  const p=path.resolve(file);
  if(kind==='ignored-self-report'&&[path.join(root,'score.json'),path.join(root,'business-audit.json')].includes(p))throw Error('collector self-report was consumed');
  if(p===target){const text=JSON.stringify(value);return args[0]==='utf8'?text:Buffer.from(text);}
 }
 return read(file,...args);
};
process.argv=[process.execPath,path.resolve('scripts/score-file-generation-native.mjs'),root,output];
let rejected=false;try{await import(pathToFileURL(process.argv[1]).href);}catch(e){rejected=true;console.log(JSON.stringify({caught:e.message.slice(0,120)}));}
assert.equal(rejected,kind!=='ignored-self-report');
`;
const names=['ignored-self-report','artifact','forecast','unknown-probability','world-posterior','process-cost','prior-failure-cost','lineage'],results=[];
for(const name of names){const r=spawnSync(process.execPath,['--input-type=module','-e',worker,name,root,path.join(out,name+'.json')],{encoding:'utf8',timeout:30000});
 results.push({name,passed:r.status===0,...(r.status!==0?{stdout:r.stdout?.slice(-1000),stderr:r.stderr?.slice(-1600)}:{})});
}
assert.deepEqual(snapshot(root),before);const report={results,originalFilesUnchanged:true,passed:results.every(r=>r.passed)};
fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
