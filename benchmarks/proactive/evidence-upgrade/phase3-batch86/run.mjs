import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {build} from 'esbuild';

const here=path.dirname(fileURLToPath(import.meta.url)), repo=path.resolve(here,'../../../..');
const read=p=>fs.readFileSync(path.resolve(here,p));
const sha=raw=>createHash('sha256').update(raw).digest('hex');
const protocol=JSON.parse(read('protocol.json'));
assert.equal(sha(read('protocol.json')),'a77d3c20356da9df7b0f18e97f1119d0c67899346e60f546f0b603a1d6830a05');
const graph=await build({entryPoints:['actor.mjs','run.mjs'],absWorkingDir:here,bundle:true,write:false,
  platform:'node',format:'esm',packages:'external',metafile:true,outdir:'unused'});
const files=new Set([...Object.keys(graph.metafile.inputs).map(f=>f.replaceAll('\\','/')),'protocol.json','inputs.json.gz',
  'collect.py','score.py','audit.py','mechanism.mjs','../phase3-batch80/score.py','../../../../scripts/collect-native-release-weeks.py',
  '../../../../tsconfig.json','../../../../package.json','../../../../package-lock.json','../../../../pnpm-lock.yaml',
  ...fs.readdirSync(path.join(here,'registries')).map(n=>'registries/'+n)]);
const binding=Object.fromEntries([...files].sort().map(p=>[p,sha(read(p))]));

function worker(dir) {
  const child=fork(path.join(here,'actor.mjs'),[],{cwd:dir,execArgv:['--import',import.meta.resolve('tsx')],
    env:{...process.env,TSX_TSCONFIG_PATH:path.join(repo,'tsconfig.json')},stdio:['ignore','ignore','inherit','ipc']});
  const closed=new Promise(resolve=>child.once('close',resolve));
  return {async stop(){if(child.connected)child.kill();await closed;},
    send(message){return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('actor timed out')),30000);
      function clean(){clearTimeout(timer);child.off('message',back);child.off('error',fail);child.off('exit',exit);}
      function fail(error){clean();reject(error);}
      function exit(code){fail(Error('worker exited '+code));}
      function back(value){clean();if(value.error)reject(Error(value.error));else resolve(value);}
      child.once('message',back);child.once('error',fail);child.once('exit',exit);
      child.send(message,e=>{if(e)fail(e);});
    });}};
}

async function execute(data,provider,arm,restart) {
  const start=performance.now(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'triage-read-'));
  for(const sub of ['journal','goals'])fs.mkdirSync(path.join(dir,sub));
  const tenant='release-triage/'+provider, segments=[];
  let actor=worker(dir), completed=0, anchor=null, previousEval=false, resumed=null;
  async function open(){
    const restored=await actor.send({stage:'open',tenant,provider,arm,completed});
    assert.deepEqual(restored,{completed,anchor});
  }
  async function close(){
    const state=await actor.send({stage:'close'});
    assert.equal(state.anchor,anchor);assert.equal(state.completed,completed);
    segments.push(state);await actor.stop();
  }
  try{
    await open();
    for(const [index,w] of data.streams[provider].entries()){
      if(!w.candidates.length)continue;
      const evaluation=w.at>=Date.parse(protocol.split);
      if(restart && evaluation && !previousEval && completed){
        await close();actor=worker(dir);await open();resumed={completed,anchor};
      }
      previousEval=evaluation;
      const candidates=w.candidates.map(([name,version])=>{
        const {digest,integrity}=data.members[name+'@'+version];
        return {name,version,digest,integrity};
      });
      const window={index,at:w.at,version:w.version,evaluation,candidates};
      const {decision,lease}=await actor.send({stage:'choose',window});
      const ref=candidates.find(c=>c.name===decision.chosenModel);
      assert.ok(ref && decision.budget.cost===1 && lease.operationId);
      const wait=performance.now();
      const manifest=data.members[ref.name+'@'+ref.version].bytes;
      assert.equal(sha(Buffer.from(manifest,'base64')),ref.digest);
      const result=await actor.send({stage:'grant',receipt:decision.id,manifest,waitingMs:performance.now()-wait});
      anchor=result.anchor;completed++;
    }
    await close();
    const records=fs.readdirSync(path.join(dir,'journal')).sort().map(file=>{
      const raw=fs.readFileSync(path.join(dir,'journal',file)), row=JSON.parse(raw);
      const goal=fs.readFileSync(path.join(dir,'goals',row.decision.id+'.json'));
      assert.equal(sha(goal),row.goalDigest);
      return {raw:raw.toString('base64'),goal:goal.toString('base64')};
    });
    const outcomes=JSON.parse(fs.readFileSync(path.join(dir,'decisions.json')));
    return {provider,tenant,arm,records,outcomes,segments,resumed,anchor,completed,hostWallMs:performance.now()-start};
  } finally {
    await actor.stop(); fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}

if(process.argv.includes('--bind')){
  fs.writeFileSync(path.join(here,'binding.json'),JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
}else{
  assert.deepEqual(binding,JSON.parse(read('binding.json')));
  const fingerprint=sha(read('binding.json')),data=JSON.parse(gunzipSync(read('inputs.json.gz')));
  const dest=path.resolve(process.argv[2]??path.join(here,'runs'));
  fs.mkdirSync(dest,{recursive:true});
  for(const provider of Object.keys(protocol.streams)){
    for(const arm of protocol.arms){
      const file=path.join(dest,provider+'-'+arm+'.json.gz');
      assert.ok(!fs.existsSync(file),'existing execution '+file);
      const result=await execute(data,provider,arm,!process.argv.includes('--uninterrupted'));
      fs.writeFileSync(file,gzipSync(JSON.stringify({...result,binding:fingerprint})),{flag:'wx'});
    }
    console.log(provider,'complete');
  }
}
