// The outer OS job includes preparation, all independent arm lifetimes,
// inner metering supervisors, post-arm accounting and final business review.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';
import * as api from '../dist/index.mjs';import {read,hash} from './lib/file-finite-lifecycle-audit.mjs';import {auditFileLifecycleEnvelope} from './lib/file-lifecycle-envelope-audit.mjs';
const [mode,arg]=process.argv.slice(2),root=path.resolve(arg??''),cwd=process.cwd();
const save=(file,value)=>{const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name).replaceAll('\\','/')]);
const budgetFor=p=>new api.FileCollectionBudget({root:p.budgetRoot,tenantId:'file-lifecycle-envelope-v1',limits:p.limits});
const execute=(exe,args)=>new Promise(resolve=>{const child=spawn(exe,args,{cwd,windowsHide:true,stdio:['ignore','pipe','pipe']});let stderr='';child.stdout.on('data',b=>process.stdout.write(b));child.stderr.on('data',b=>{stderr=(stderr+b).slice(-6000);process.stderr.write(b);});child.once('error',e=>resolve({exit:null,error:e.message,stderr}));child.once('close',exit=>resolve({exit,stderr}));});
if(mode==='--prepare'){
 assert.equal(process.platform,'win32');assert.ok(!fs.existsSync(root)&&!fs.existsSync(root+'.protocol.json'));fs.mkdirSync(path.dirname(root),{recursive:true});
 const limits={cpuMs:600000,wallMs:660000,credits:990,queries:120,actions:120,modelTokens:0},armIds=['full','frozen','reset','shuffled','static','no-query'];
 const code=Object.fromEntries([...walk('src'),...walk('dist'),...walk('scripts'),'package.json','package-lock.json'].map(f=>[f,hash(fs.readFileSync(f))]));
 const request={version:'process-tree-request.v1',executable:process.execPath,args:[path.resolve('scripts/run-file-lifecycle-envelope.mjs'),'--collect',root],cwd,budget:{cpuMs:limits.cpuMs,wallMs:limits.wallMs},pollMs:10};
 const p={version:'file-lifecycle-envelope.v1',budgetRoot:root+'-budget',limits,request,armIds,allocation:'equal-share-outer-exclusive.v1',shares:Object.fromEntries(armIds.map(id=>[id,1/6])),
  attributedArmLimits:{cpuMs:190000,wallMs:290000,credits:273,queries:20,actions:20,modelTokens:0},code,registeredAt:Date.now()};save(root+'.protocol.json',p);
 budgetFor(p).reserve({id:'envelope',operationId:'six-independent-learning-processes',occurrence:'once',outputRoot:root,request,toolBudget:{tariff:324,queries:120,actions:120}});
 console.log(JSON.stringify({prepared:true,limits,attributedArmLimits:p.attributedArmLimits}));
}else if(mode==='--launch'){
 const p=read(root+'.protocol.json');for(const [f,h]of Object.entries(p.code))assert.equal(hash(fs.readFileSync(f)),h,'frozen source changed');
 const budget=budgetFor(p),q=budget.claimLaunch('envelope'),result=await execute('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',q.requestPath,'-Report',q.reportPath]);
 const observed=budget.observe('envelope');save(root+'.launch.json',{result,observed});assert.equal(observed.process?.success,true,'failed or unknown envelope; retain costs and do not retry');
 const proof=auditFileLifecycleEnvelope(root);budget.settleVerified('envelope',{...proof.business,evidenceDigest:proof.evidenceDigest});assert.equal(budget.withinBudget(),true);
 save(path.join(root,'settled-score.json'),auditFileLifecycleEnvelope(root));console.log(JSON.stringify({settled:true,liability:budget.liability(),fullSystemCostsMeasured:false}));
}else if(mode==='--collect'){
 const p=read(root+'.protocol.json'),a=budgetFor(p).checkBinding('envelope','file-lifecycle-envelope-v1',root,p.request);assert.equal(a.state,'launch-claimed');assert.ok(!fs.existsSync(root));
 for(const [f,h]of Object.entries(p.code))assert.equal(hash(fs.readFileSync(f)),h,'frozen source changed');fs.mkdirSync(root);
 for(const f of Object.keys(p.code)){const dest=path.join(root,'source-snapshot',f);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(f,dest);}
 const study=path.join(root,'study'),driver=path.resolve('scripts/run-file-finite-lifecycle.mjs');
 for(const action of ['--prepare','--launch']){const result=await execute(process.execPath,[driver,action,study]);assert.equal(result.exit,0,result.stderr||result.error);}
 const report=path.join(root,'study-audit.json'),result=await execute(process.execPath,[path.resolve('scripts/score-file-finite-lifecycle.mjs'),'--study',study,report]);assert.equal(result.exit,0,result.stderr||result.error);
 for(const [f,h]of Object.entries(p.code))assert.equal(hash(fs.readFileSync(f)),h,'frozen source changed');
 save(path.join(root,'completion.json'),{pid:process.pid,at:Date.now(),studyAuditSha256:hash(fs.readFileSync(report))});
}else throw Error('expected --prepare, --launch or --collect');
