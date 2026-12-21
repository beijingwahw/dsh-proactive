import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID,randomInt,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import readline from 'node:readline';
import assert from 'node:assert/strict';

const [command,location,runId]=process.argv.slice(2),root=path.resolve(location);
const script=fileURLToPath(import.meta.url),repo=path.dirname(path.dirname(script));
const at=(...segments)=>path.join(root,...segments);
const read=f=>JSON.parse(fs.readFileSync(f));
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const save=(f,obj)=>fs.writeFileSync(f,JSON.stringify(obj)+'\n',{flag:'wx',flush:true});

async function freshDesign(){
  const {prepareDesign}=await import('./lib/file-history-design.mjs');
  const base=prepareDesign(),config=base.config,f=config.finiteEvidence,w=f.world;
  const contexts=[randomUUID(),randomUUID()];
  f.pairs=f.pairs.slice(0,2);
  for(const [i,{query,goal}] of f.pairs.entries()){
    query.phase=goal.phase='eval';query.evidencePlan.context=goal.evidenceFrom.context=contexts[i];
  }
  const profile=f.processCostProfile,fees=Object.values(profile.contexts)[0];
  profile.contexts=Object.fromEntries(contexts.map(key=>[key,fees]));
  f.queryControl='value';f.tariffBudget=8;config.informationBudget=1;config.mode='full';
  // At stage one each file is equally likely to be valid even conditional on
  // Q. Knowing Q AND the executed outcome identifies the persistent mechanism.
  w.models=[0,1].map(m=>({id:'m'+m,prior:.5,contexts:Object.fromEntries(contexts.map((k,i)=>[k,
    [false,true].map(q=>{const y=i===0?q!==Boolean(m):m===0;return {query:[q,!q],goal:[y,!y],probability:.5};})]))}));
  const cases=[0,1].flatMap(m=>[0,1].flatMap(bit=>[1,2].map(horizon=>({id:randomUUID(),m,bit,horizon}))));
  return {version:'file-delayed-information.v1',config,cases,contexts,entropy:base.entropy,limits:base.budgetPerPhase};
}
function rotationDesign(parentFile){
  const parent=read(parentFile);assert.equal(parent.version,'file-delayed-information.v1');assert.equal(parent.cases.length,8);
  const first=randomBytes(6).readUIntBE(0,6),terminalDraws=Array.from({length:4},(_,i)=>(first+i*2**46)%2**48);
  const cases=parent.cases.flatMap(({m,bit,horizon})=>terminalDraws.map((_,rotation)=>({id:randomUUID(),m,bit,horizon,rotation})));
  return {version:'file-delayed-information-rotation.v1',config:parent.config,contexts:parent.contexts,entropy:parent.entropy,
    limits:parent.limits,cases,rotation:{parentProtocol:hash(parentFile),terminalDraws,spacing:2**46,origin:'fresh-crypto-uniform-48',
      sampleSize:'one complete four-position orbit; paired across mechanisms, cue values and planning horizons'}};
}
if(command==='prepare'||command==='prepare-rotations'){
  const parentFile=runId&&path.resolve(runId);
  const design=command==='prepare'?await freshDesign():rotationDesign(parentFile);
  const {cases}=design;
  for(let i=cases.length-1;i>0;i--){const j=randomInt(i+1);[cases[i],cases[j]]=[cases[j],cases[i]];}
  fs.mkdirSync(root);
  const sources=['scripts/run-file-delayed-value.mjs','scripts/score-file-delayed-value.mjs','scripts/lib/file-history-design.mjs',
    'scripts/measure-process-tree.ps1','scripts/lib/ProcessTreeMeter.cs',...fs.readdirSync(path.join(repo,'src/runtime/finite-evidence-audit')).filter(n=>n.endsWith('.mjs')).map(n=>'src/runtime/finite-evidence-audit/'+n)];
  const files={};
  for(const [src,dest] of [...sources.map(n=>[n,'registered/'+n]),['scripts/lib/file-history-actor.mjs','actor.mjs'],['dist/index.mjs','engine.mjs']]){
    fs.mkdirSync(path.dirname(at(dest)),{recursive:true});fs.copyFileSync(path.join(repo,src),at(dest));files[dest]=hash(at(dest));
  }
  if(design.rotation){
    fs.copyFileSync(parentFile,at('original-protocol.json'));
    const parent=read(parentFile);
    for(const file of ['engine.mjs','actor.mjs'])assert.equal(files[file],parent.files[file]);
    files['original-protocol.json']=hash(at('original-protocol.json'));
  }
  const p={...design,
    executable:process.execPath,executableHash:hash(process.execPath),node:process.version,registeredRoot:root,files,
    modelTokens:0,primary:'verified second target and total two-task credits including actual OS CPU and elapsed costs',
    mechanism:'the first decision has zero gross immediate value of information, the second can benefit from its verified outcome',
    unit:'work-credit',population:false};
  save(at('protocol.json'),p);
  for(const c of cases)save(at(c.id+'.request.json'),{version:'process-tree-request.v1',executable:p.executable,cwd:root,
    args:[at('registered/scripts/run-file-delayed-value.mjs'),'worker',root,c.id],budget:p.limits,pollMs:10});
  console.log(JSON.stringify({cases:cases.length,protocol:hash(at('protocol.json'))}));
}else if(command==='launch'){
  const p=read(at('protocol.json'));
  assert.equal(root,p.registeredRoot);assert.equal(hash(process.execPath),p.executableHash);
  for(const [n,h] of Object.entries(p.files))assert.equal(hash(at(n)),h);
  const {scoreProcessTree}=await import(pathToFileURL(at('registered/src/runtime/finite-evidence-audit/process-tree-cost.mjs')).href);
  for(const c of p.cases){
    const request=at(c.id+'.request.json'),report=at(c.id+'.report.json'),claim=at(c.id+'.claim.json');
    const binding={protocol:hash(at('protocol.json')),request:hash(request)};
    assert.deepEqual(read(request),{version:'process-tree-request.v1',executable:p.executable,cwd:root,
      args:[at('registered/scripts/run-file-delayed-value.mjs'),'worker',root,c.id],budget:p.limits,pollMs:10});
    if(fs.existsSync(claim))assert.deepEqual(read(claim),binding);
    else{
      save(claim,binding);
      const meter=spawn('pwsh',['-NoProfile','-File',at('registered/scripts/measure-process-tree.ps1'),'-Request',request,'-Report',report],
        {windowsHide:true,stdio:'inherit'});
      const [code]=await once(meter,'close');assert.equal(code,0);
    }
    const os=scoreProcessTree(read(report),fs.readFileSync(request,'utf8'));
    assert.ok(os.success&&os.withinBudget&&fs.existsSync(at(c.id+'.done.json')));
  }
}else if(command==='worker'){
  const p=read(at('protocol.json')),c=p.cases.find(c=>c.id===runId);assert.ok(c);
  assert.deepEqual(read(at(c.id+'.claim.json')),{protocol:hash(at('protocol.json')),request:hash(at(c.id+'.request.json'))});
  const dir=at(runId);fs.mkdirSync(dir);fs.mkdirSync(path.join(dir,'input'));
  function write(revision,valid){
    for(const [i,s]of p.config.scopes.entries())fs.writeFileSync(path.join(dir,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision,value:i===valid?42:-1,unit:'ms'}));
  }
  write(0,1);
  const child=spawn(process.execPath,[at('actor.mjs')],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const finished=once(child,'close');finished.catch(()=>{});
  const input=readline.createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const fd=fs.openSync(at(c.id+'.jsonl'),'wx');
  const send=(kind,data={})=>child.stdin.write(JSON.stringify({kind,...data})+'\n');
  async function receive(kind,id){
    const {done,value}=await input.next();assert.equal(done,false);const row=JSON.parse(value);
    assert.equal(row.kind,kind);if(id)assert.equal(row.task,id);
    fs.writeSync(fd,value+'\n');fs.fsyncSync(fd);return row;
  }
  try{
    const config=structuredClone(p.config);config.finiteEvidence.horizon=c.horizon;
    send('open',{phase:'eval',config});
    for(const [i,{query,goal}]of config.finiteEvidence.pairs.entries()){
      const terminal=i===1&&p.rotation?{...p.entropy[goal.id],action:p.rotation.terminalDraws[c.rotation]}:p.entropy[goal.id];
      send('entropy',{values:{[query.id]:p.entropy[query.id],[goal.id]:terminal}});
      await receive('query-frozen',query.id);write(2*i+1,i?1-c.bit:c.bit);send('query-released');
      await receive('action-frozen',goal.id);write(2*i+2,i?c.m:c.bit^c.m);send('target-released');
      await receive('settled',goal.id);
    }
    const last=await receive('complete');child.stdin.end();const [code]=await finished;assert.equal(code,0);
    save(at(c.id+'.done.json'),{environmentPid:process.pid,...last});
  }finally{fs.closeSync(fd);child.stdin.destroy();if(child.exitCode===null)child.kill();}
}else throw Error('expected prepare, launch or worker');
