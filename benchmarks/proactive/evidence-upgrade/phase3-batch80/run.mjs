import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';

const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'../../../..');
const load=name=>JSON.parse(gunzipSync(fs.readFileSync(path.join(here,'inputs',name+'.json.gz'))));
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const protocol=JSON.parse(fs.readFileSync(path.join(here,'protocol.json')));
const runtime='../../../../src/runtime/';
const files=['protocol.json','actor.mjs','run.mjs',...['revision-read-planner.ts','operation-ledger.ts','counterfactual-decision-ledger.ts'].map(p=>runtime+p),
  ...fs.readdirSync(path.join(here,'inputs')).sort().map(p=>'inputs/'+p)];
const binding=Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(path.resolve(here,f)))]));
assert.equal(binding['protocol.json'],'0fd8352c1f85b3590a148279408008e279d6cd8a3484b018d710efc2e23537bd');
const frozen=path.join(here,'binding.json');
if(process.argv.includes('--bind'))fs.writeFileSync(frozen,JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
else{
  assert.deepEqual(binding,JSON.parse(fs.readFileSync(frozen)));
  const out=path.resolve(process.argv[2]??path.join(here,'runs'));
  fs.mkdirSync(out,{recursive:true});
  for(const panel of protocol.panels){
    const data=load(panel.id),index=load(panel.provider+'-index'),members=load(panel.provider+'-offers');
    const events=Object.keys(members).map(version=>({version,at:Date.parse(index[version][0])}))
      .sort((a,b)=>a.at-b.at||a.version.localeCompare(b.version));
    for(const arm of protocol.arms){
      const f=path.join(out,panel.id+'-'+arm+'.json.gz');assert.ok(!fs.existsSync(f),'existing recording '+f);
      const result=await replay(panel,arm,data,events);
      fs.writeFileSync(f,gzipSync(JSON.stringify({...result,binding:sha(fs.readFileSync(frozen))})),{flag:'wx'});
    }
    console.log(panel.id,protocol.arms.length,'runs');
  }
}
async function replay(panel,arm,data,events){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'revision-timing-'));
  fs.mkdirSync(path.join(dir,'goals'));
  const child=fork(path.join(here,'actor.mjs'),[],{cwd:dir,execArgv:['--import',import.meta.resolve('tsx')],
    env:{...process.env,TSX_TSCONFIG_PATH:path.join(repo,'tsconfig.json')},stdio:['ignore','ignore','inherit','ipc']});
  const closed=new Promise(resolve=>child.once('close',resolve));
  function send(message){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('actor timed out')),30000);
      function clean(){clearTimeout(timer);child.off('message',messageBack);child.off('exit',exit);child.off('error',fail);}
      function fail(err){clean();reject(err);}
      function exit(code){fail(Error('actor exited '+code));}
      function messageBack(m){clean();if(m.error)reject(Error(m.error));else resolve(m);}
      child.once('message',messageBack);child.once('exit',exit);child.once('error',fail);
      child.send(message,e=>{if(e)fail(e);});
    });
  }
  try{
    const tenant='release-range/'+panel.consumer,records=[];
    await send({stage:'open',arm,tenant,provider:panel.provider,train:protocol.train,total:protocol.train+protocol.evaluation,
      horizon:protocol.horizon,limit:protocol.readsPerPhase,cost:protocol.readCost,premium:protocol.coldPremium});
    async function act(message,digest){
      const step=await send(message);
      if(step.lease){
        const bytes=Buffer.from(data.blobs[digest],'base64');assert.equal(sha(bytes),digest);
        Object.assign(step,await send({stage:'bytes',decisionId:step.decision.id,base64:bytes.toString('base64')}),{readBytes:bytes.length});
      }
      if(step.goal){
        assert.equal(step.goal,step.decision.id);assert.match(step.goal,/^decision\.[a-f0-9-]{36}$/);
        const bytes=fs.readFileSync(path.join(dir,'goals',step.goal+'.json'));
        step.goal={base64:bytes.toString('base64'),digest:sha(bytes)};
      }
      return step;
    }
    for(let i=0;i<data.rows.length-1;i++){
      const row=data.rows[i],at=Date.parse(row.cutoff),end=Date.parse(data.rows[i+1].cutoff);
      const {name,version,integrity}=row.sources[0],digest=row.blobs[0];assert.equal(name,panel.consumer);
      const ref={name,version,integrity,digest};
      const advance=await act({stage:'start',index:i,week:row.id,ref,at},digest),offers=[];
      for(const event of events.filter(e=>e.at>at&&e.at<=end))offers.push(await act({stage:'offer',...event},digest));
      records.push({advance,offers});
    }
    return {tenant,arm,provider:panel.provider,records,...await send({stage:'close'})};
  }finally{
    if(child.connected)child.kill();
    await closed;fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
