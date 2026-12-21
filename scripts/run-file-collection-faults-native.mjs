import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {FileCollectionBudget} from '../src/index.ts';
import {scoreProcessTree} from './lib/process-tree-cost.mjs';
const root=path.resolve(process.argv[2]);assert.ok(process.argv[2]&&!fs.existsSync(root)&&process.platform==='win32');fs.mkdirSync(root,{recursive:true});
const results=[];
for(const [name,executable,args,wall]of [
 ['nonzero',process.execPath,['-e','process.exit(7)'],5000],
 ['timeout',process.execPath,['-e','setTimeout(()=>{},10000)'],200],
 ['launch-failure',path.join(root,'nonexistent-executable.exe'),[],5000],
]){
 const dir=path.join(root,name),budgetRoot=dir+'-budget',request={version:'process-tree-request.v1',executable,args,cwd:process.cwd(),budget:{cpuMs:2000,wallMs:wall},pollMs:10};
 const b=new FileCollectionBudget({root:budgetRoot,tenantId:'fault-probe',limits:{cpuMs:5000,wallMs:10000,credits:20,queries:1,actions:1,modelTokens:0}});
 b.reserve({id:name,operationId:name+'-probe',occurrence:'once',outputRoot:dir,request,toolBudget:{tariff:1,queries:1,actions:1}});const a=b.claimLaunch(name);
 const r=spawnSync('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',a.requestPath,'-Report',a.reportPath],{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:1024*1024});
 assert.notEqual(r.status,0);const observed=b.observe(name),raw=fs.readFileSync(a.requestPath,'utf8'),report=JSON.parse(fs.readFileSync(a.reportPath)),scored=scoreProcessTree(report,raw);
 assert.throws(()=>b.claimLaunch(name));assert.throws(()=>b.reserve({id:name+'-retry',operationId:name+'-probe',occurrence:'once',outputRoot:dir+'-retry',request,toolBudget:{tariff:1,queries:1,actions:1}}));
 assert.equal(observed.business,null);if(name==='launch-failure'){assert.equal(observed.state,'unknown');assert.equal(scored.identifiable,false);assert.equal(b.liability().cpuMs,2000);}
 else{assert.equal(observed.state,'observed');assert.equal(observed.process.success,false);assert.equal(observed.process.cpuMs,scored.cpuMs);assert.equal(observed.process.wallMs,scored.wallMs);if(name==='timeout')assert.equal(scored.termination,'wall-budget');else assert.equal(scored.rootExitCode,7);}
 const before=fs.readFileSync(path.join(budgetRoot,'budget.json'));assert.deepEqual(FileCollectionBudget.open(budgetRoot).snapshot(),b.snapshot());assert.deepEqual(fs.readFileSync(path.join(budgetRoot,'budget.json')),before);
 results.push({name,processExit:r.status,state:observed.state,measured:scored,liability:b.liability(),businessVerified:false,retryBlocked:true,root:budgetRoot});
}
fs.writeFileSync(path.join(root,'results.json'),JSON.stringify({classification:'independent native infrastructure probes; no business target reward or retry',results},null,2),{flag:'wx'});console.log(JSON.stringify({cases:results.length,measuredFailures:results.filter(x=>x.measured.identifiable).length,unknownFailures:results.filter(x=>!x.measured.identifiable).length,retryBlocked:true}));
