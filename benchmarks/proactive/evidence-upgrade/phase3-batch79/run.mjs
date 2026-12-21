import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../../../..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const packed=name=>JSON.parse(gunzipSync(fs.readFileSync(name)));
const protocol=JSON.parse(fs.readFileSync(path.join(here,'protocol.json')));
const inputPaths=['protocol.json','review-actor.mjs','run.mjs','../../../../src/runtime/counterfactual-decision-ledger.ts','../../../../src/runtime/operation-ledger.ts',
  ...Array.from(new Set(protocol.panels.map(p=>'providers/'+p.provider+'.json.gz')))];
const hashes=Object.fromEntries(inputPaths.map(p=>[p,sha(fs.readFileSync(path.resolve(here,p)))]));
assert.equal(hashes['protocol.json'],'c883b848ff78debb6c003157670527dbe3fc13fe189781cde2c1dfc2a2677bb4');
const bindingPath=path.join(here,'run-binding.json');
if(process.argv.includes('--bind')){
  fs.writeFileSync(bindingPath,JSON.stringify(hashes,null,2)+'\n',{flag:'wx'});
}else{
  assert.deepEqual(hashes,JSON.parse(fs.readFileSync(bindingPath)));
  const binding=sha(fs.readFileSync(bindingPath));
  const dest=path.resolve(process.argv[2]??path.join(here,'runs'));
  fs.mkdirSync(dest,{recursive:true});
  for(const panel of protocol.panels){
    const catalog=packed(path.join(here,'providers',panel.provider+'.json.gz'));
    const source=path.join(here,'..',panel.file);
    assert.equal(sha(fs.readFileSync(source)),panel.sha256);
    const data=packed(source);
    const releases=Object.entries(catalog.members).map(([version])=>({version,at:Date.parse(catalog.index[version].time)}))
      .sort((a,b)=>a.at-b.at||a.version.localeCompare(b.version));
    for(const arm of protocol.arms){
      const out=path.join(dest,panel.consumer+'-'+arm+'.json.gz');
      assert.ok(!fs.existsSync(out),'recording already exists: '+out);
      const run=await replay(panel,arm,data,releases);
      fs.writeFileSync(out,gzipSync(JSON.stringify({...run,binding})),{flag:'wx'});
    }
    console.log(panel.consumer,protocol.arms.length,'recordings');
  }
}

async function replay(panel,arm,data,releases){
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'declared-offer-'));
  const actorDir=path.join(work,'actor'),inputs=path.join(work,'inputs');
  fs.mkdirSync(path.join(actorDir,'goals'),{recursive:true});
  fs.mkdirSync(inputs);
  const child=fork(path.join(here,'review-actor.mjs'),[],{cwd:actorDir,env:{...process.env,TSX_TSCONFIG_PATH:path.join(root,'tsconfig.json')},
    execArgv:['--import',import.meta.resolve('tsx')],stdio:['ignore','ignore','inherit','ipc']});
  const exited=new Promise(resolve=>child.once('close',resolve));
  function request(m){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('actor timeout')),30000);
      function clean(){clearTimeout(timer);child.off('exit',exited);child.off('message',receive);child.off('error',fail);}
      function fail(err){clean();reject(err);}
      function exited(code){fail(Error('actor exited '+code));}
      function receive(r){clean();if(r.error)reject(Error(r.error));else resolve(r);}
      child.once('error',fail);child.once('exit',exited);child.once('message',receive);
      child.send(m,err=>{if(err)fail(err);});
    });
  }
  try{
    for(const [digest,encoded] of Object.entries(data.blobs)){
      const bytes=Buffer.from(encoded,'base64');
      assert.equal(sha(bytes),digest);
      fs.writeFileSync(path.join(inputs,digest),bytes,{flag:'wx'});
    }
    const tenant='release-range/'+panel.consumer;
    await request({stage:'open',tenant,arm,provider:panel.provider,train:protocol.train,limit:protocol.readsPerPhase});
    const records=[];
    async function act(message,ref){
      const initial=await request(message);
      if(initial.lease){
        const bytes=fs.readFileSync(path.join(inputs,ref.digest));
        const completed=await request({stage:'bytes',decisionId:initial.decision.id,base64:bytes.toString('base64')});
        Object.assign(initial,completed,{bytes:bytes.length});
      }
      if(initial.artifact){
        assert.equal(initial.artifact,'goals/'+initial.decision.id+'.json');
        const bytes=fs.readFileSync(path.join(actorDir,initial.artifact));
        initial.artifact={name:initial.artifact,bytes:bytes.toString('base64'),digest:sha(bytes)};
      }
      return initial;
    }
    for(let i=0;i<protocol.train+protocol.eval;i++){
      const row=data.rows[i],at=Date.parse(row.cutoff),through=Date.parse(data.rows[i+1].cutoff);
      const slot=row.sources.findIndex(s=>s.name===panel.consumer);
      assert.ok(slot>=0);
      const {name,version,integrity}=row.sources[slot];
      const ref={name,version,integrity,digest:row.blobs[slot]};
      const advance=await act({stage:'start',week:row.id,phase:i<protocol.train?'train':'eval',ref,at,through},ref);
      const arrivals=[];
      for(const offer of releases.filter(r=>r.at>at&&r.at<=through)){
        arrivals.push(await act({stage:'offer',...offer},ref));
      }
      const end=await request({stage:'end',at:through});
      assert.equal(end.offers,arrivals.length);
      records.push({advance,arrivals});
    }
    return {consumer:panel.consumer,provider:panel.provider,arm,tenant,records,...await request({stage:'close'})};
  }finally{
    if(child.connected)child.kill();
    await exited;
    fs.rmSync(work,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
