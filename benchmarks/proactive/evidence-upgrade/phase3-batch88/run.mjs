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
const sha=b=>createHash('sha256').update(b).digest('hex');
const protocol=JSON.parse(read('protocol.json'));
assert.equal(sha(read('protocol.json')),'194d9174274798cf1344e38e131a7cef01b6724482436a6f687938e1eb16f410');
const graph=await build({entryPoints:['actor.mjs','run.mjs'],absWorkingDir:here,bundle:true,write:false,platform:'node',format:'esm',packages:'external',metafile:true,outdir:'unused'});
const files=new Set([...Object.keys(graph.metafile.inputs).map(p=>p.replaceAll('\\','/')),'protocol.json','inputs.json.gz','collect.py','audit.py','score.py','mechanism.mjs',
  '../phase3-batch80/score.py','../phase3-batch86/collect.py','../phase3-batch86/protocol.json','../../../../scripts/collect-native-release-weeks.py',
  '../../../../package.json','../../../../tsconfig.json','../../../../pnpm-lock.yaml','../../../../package-lock.json',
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
async function execute(data,provider,arm,price,restart){
  const t=performance.now(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'selective-review-'));
  for(const sub of ['decisions','journal','goals'])fs.mkdirSync(path.join(dir,sub));
  const tenant='weekly-review/'+provider, segments=[];
  let actor=worker(dir), anchor=null, count=0, wasEval=false,resumed=null;
  async function open(){
    assert.deepEqual(await actor.send({stage:'open',provider,tenant,arm,price,completed:count}),{count,anchor});
  }
  async function close(){
    const result=await actor.send({stage:'close'});assert.equal(result.count,count);assert.equal(result.anchor,anchor);
    segments.push(result);await actor.stop();
  }
  try{
    await open();
    const windows=data.streams[provider];
    for(const [index,w] of windows.entries()){
      if(!w.candidates.length)continue;
      const evaluation=w.at>Date.parse(protocol.split);
      if(restart && evaluation && !wasEval && count){await close();actor=worker(dir);await open();resumed={count,anchor};}
      wasEval=evaluation;
      const candidates=w.candidates.map(([name,version])=>{
        const {integrity,digest}=data.members[name+'@'+version];return {name,version,integrity,digest};
      });
      const window={index,at:w.at,version:w.version,remaining:windows.length-index,evaluation,candidates};
      const chosen=await actor.send({stage:'choose',window});
      let done=chosen;
      if(chosen.lease){
        const startWait=performance.now();
        const d=chosen.decision, ref=candidates.find(c=>c.name===d.chosenModel);
        assert.ok(ref);assert.equal(d.budget.cost,price);
        const manifest=data.members[ref.name+'@'+ref.version].bytes;
        assert.equal(sha(Buffer.from(manifest,'base64')),ref.digest);
        done=await actor.send({stage:'grant',receipt:d.id,manifest,waitingMs:performance.now()-startWait});
      } else assert.equal(chosen.decision.chosenModel,'@skip');
      assert.equal(done.count,count+1);count=done.count;anchor=done.anchor;
    }
    await close();
    const records=fs.readdirSync(path.join(dir,'journal')).sort().map(file=>{
      const raw=fs.readFileSync(path.join(dir,'journal',file));
      const row=JSON.parse(raw),id=row.decision.id, g=path.join(dir,'goals',id+'.json');
      const original=fs.readFileSync(path.join(dir,'decisions',id+'.json'));
      assert.deepEqual(JSON.parse(original),row.decision);
      return {raw:raw.toString('base64'),original:original.toString('base64'),goal:fs.existsSync(g)?fs.readFileSync(g).toString('base64'):null};
    });
    return {provider,tenant,arm,price,records,segments,anchor,resumed,hostWallMs:performance.now()-t};
  }finally{await actor.stop();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});}
}
if(process.argv.includes('--bind')){
  fs.writeFileSync(path.join(here,'binding.json'),JSON.stringify(binding,null,2)+'\n',{flag:'wx'});
}else{
  assert.deepEqual(binding,JSON.parse(read('binding.json')));
  const fingerprint=sha(read('binding.json')),data=JSON.parse(gunzipSync(read('inputs.json.gz')));
  const dest=path.resolve(process.argv[2]??path.join(here,'runs')); fs.mkdirSync(dest,{recursive:true});
  for(const provider of Object.keys(protocol.streams)){
    for(const price of protocol.prices){
      for(const arm of protocol.arms){
        const file=path.join(dest,[provider,price,arm].join('-')+'.json.gz');
        assert.ok(!fs.existsSync(file),'existing execution '+file);
        const result=await execute(data,provider,arm,price,!process.argv.includes('--uninterrupted'));
        fs.writeFileSync(file,gzipSync(JSON.stringify({...result,binding:fingerprint})),{flag:'wx'});
      }
    }
    console.log(provider,'complete');
  }
}
