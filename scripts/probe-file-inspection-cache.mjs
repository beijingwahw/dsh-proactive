// Real filesystem and OS costs; synthetic repeated-revision workload, no LLM.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {spawn} from 'node:child_process';import {pathToFileURL} from 'node:url';
const [mode,location,id]=process.argv.slice(2),root=path.resolve(location);
const read=f=>JSON.parse(fs.readFileSync(f)),hash=b=>createHash('sha256').update(b).digest('hex');
const save=(f,v)=>fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
if(mode==='--prepare'){
 assert.ok(!fs.existsSync(root));fs.mkdirSync(root,{recursive:true});
 for(const [from,to]of [['dist/index.mjs','engine.mjs'],['scripts/probe-file-inspection-cache.mjs','worker.mjs']])fs.copyFileSync(from,path.join(root,to));
 const cases=['none','reuse','bypass','bypass','reuse','none'].map((method,i)=>({id:'run-'+i,method}));
 const protocol={version:'file-inspection-cache-probe.v1',cases,tasks:12,tenantId:'inspection-cache-probe',
  sources:Object.fromEntries(['engine.mjs','worker.mjs'].map(f=>[f,hash(fs.readFileSync(path.join(root,f)))])),
  budgetPerProcess:{cpuMs:30000,wallMs:60000},modelTokens:0,queriesPerRun:12,actionsPerRun:12,
  scope:'whole worker: import, input generation, planning, fresh-byte inspection, execution, goal verification, checkpointing and recovery',
  excluded:['OS measurement supervisor','launch authorization','post-hoc independent scorer'],fullSystemCostsMeasured:false,syntheticTaskClocks:true};
 save(path.join(root,'protocol.json'),protocol);
 for(const c of cases)save(path.join(root,c.id+'.request.json'),{version:'process-tree-request.v1',executable:process.execPath,args:[path.join(root,'worker.mjs'),'--worker',root,c.id],cwd:process.cwd(),budget:protocol.budgetPerProcess,pollMs:10});
 console.log(JSON.stringify({prepared:true,cases:cases.length,modelTokens:0}));
}else if(mode==='--launch'){
 const p=read(path.join(root,'protocol.json'));for(const [f,h]of Object.entries(p.sources))assert.equal(hash(fs.readFileSync(path.join(root,f))),h);
 for(const c of p.cases){
  // Exclusive, durable claim prevents automatically repeating an ambiguous run.
  const file=path.join(root,c.id+'.launch.json'),fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify({id:c.id,at:Date.now(),requestHash:hash(fs.readFileSync(path.join(root,c.id+'.request.json')))}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const result=await new Promise((resolve,reject)=>{const child=spawn('pwsh',['-NoProfile','-File',path.resolve('scripts/measure-process-tree.ps1'),'-Request',path.join(root,c.id+'.request.json'),'-Report',path.join(root,c.id+'.report.json')],{windowsHide:true,stdio:['ignore','ignore','pipe']});let error='';child.stderr.on('data',b=>error=(error+b).slice(-2000));child.once('error',reject);child.once('close',code=>resolve({code,error}));});
  console.log(JSON.stringify({id:c.id,method:c.method,...result}));assert.equal(result.code,0,result.error);
 }
}else if(mode==='--worker'){
 const p=read(path.join(root,'protocol.json')),c=p.cases.find(c=>c.id===id);assert.ok(c);for(const [f,h]of Object.entries(p.sources))assert.equal(hash(fs.readFileSync(path.join(root,f))),h);
 assert.equal(read(path.join(root,id+'.launch.json')).requestHash,hash(fs.readFileSync(path.join(root,id+'.request.json'))));
 const api=await import(pathToFileURL(path.join(root,'engine.mjs'))),dir=path.join(root,id);fs.mkdirSync(dir);fs.mkdirSync(path.join(dir,'input'));
 const write=(revision,good)=>{for(const s of ['s0','s1'])fs.writeFileSync(path.join(dir,'input',s+'.txt'),JSON.stringify({schema:'config.v1',revision,value:s===good?42:-2,unit:'ms'}));};write(0,'s1');let now=10000;
 const options={root:dir,tenantId:p.tenantId,scopes:['s0','s1'],seed:17,mode:'frozen',objective:'valid-config',forecast:'task-window',information:'always',actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'cache-probe-fixed-draw',draw:()=>2**47},now:()=>now,
  ...(c.method==='none'?{}:{inspectionCache:{version:'file-inspection-cache.v1',mode:c.method,maxEntries:4,maxAgeMs:86400000}})};
 let d=new api.FileChangeDomain(options);
 for(let i=0;i<p.tasks;i++){
  now=10000+i*3000;const t={id:'t'+i,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000};await d.plan(t);write(i%2+1,i%2?'s1':'s0');now=t.windowEnd;
  await d.acquireInformation(t.id);await d.execute(t.id);d.settle(t.id);
 }
 const s=d.snapshot();d=new api.FileChangeDomain(options);assert.deepEqual(d.snapshot(),s);save(path.join(dir,'completion.json'),{pid:process.pid,taskIds:s.records.map(r=>r.task.id),node:process.version});
}else throw Error('unknown probe command');
