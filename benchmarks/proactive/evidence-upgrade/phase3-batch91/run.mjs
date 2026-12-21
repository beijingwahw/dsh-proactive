import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {build} from 'esbuild';
import {CounterfactualDecisionLedger} from '../../../../src/runtime/counterfactual-decision-ledger.ts';
import {OperationLedger,operationId,operationBinding} from '../../../../src/runtime/operation-ledger.ts';
import {declarationStatus} from '../../../../src/runtime/release-triage.ts';
import {appendReviewWeek,withholdPaidLabel} from '../../../../src/runtime/review-information-value.ts';

const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'../../../..');
const read=p=>fs.readFileSync(path.resolve(here,p)),sha=raw=>createHash('sha256').update(raw).digest('hex');
const protocol=JSON.parse(read('protocol.json'));
assert.equal(sha(read('protocol.json')),'da4151dd0714407beaf0c081a9dd6eecc33fd01d84c78387b80a55a219838c9a');
const graph=await build({entryPoints:['run.mjs','actor.mjs'],absWorkingDir:here,bundle:true,write:false,
  platform:'node',format:'esm',packages:'external',metafile:true,outdir:'unused'});
const files=new Set([...Object.keys(graph.metafile.inputs).map(p=>p.replaceAll('\\','/')),'protocol.json','inputs.json.gz',
  'score.py','audit.py','collect.py','mechanism.mjs','../phase3-batch88/audit.py','../phase3-batch88/collect.py',
  '../phase3-batch88/protocol.json','../phase3-batch86/collect.py','../phase3-batch86/protocol.json','../phase3-batch80/score.py',
  '../../../../scripts/collect-native-release-weeks.py','../../../../package.json','../../../../package-lock.json',
  '../../../../pnpm-lock.yaml','../../../../tsconfig.json',...fs.readdirSync(path.join(here,'registries')).map(n=>'registries/'+n)]);
const binding=Object.fromEntries([...files].sort().map(p=>[p,sha(read(p))]));
const unpack=s=>JSON.parse(Buffer.from(s,'base64'));
const write=(file,contents)=>fs.writeFileSync(file,contents,{flag:'wx'});

function worker(dir){
  const child=fork(path.join(here,'actor.mjs'),[],{cwd:dir,execArgv:['--import',import.meta.resolve('tsx')],
    env:{...process.env,TSX_TSCONFIG_PATH:path.join(repo,'tsconfig.json')},stdio:['ignore','ignore','inherit','ipc']});
  const closed=new Promise(resolve=>child.once('close',resolve));
  return {async stop(){if(child.connected)child.kill();await closed;},
    send(message){return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('planner timeout')),30000);
      function clean(){clearTimeout(timer);child.off('message',back);child.off('exit',exit);child.off('error',fail);}
      function fail(error){clean();reject(error);}
      function back(v){clean();if(v.error)reject(Error(v.error));else resolve(v);}
      function exit(code){fail(Error('planner exited '+code));}
      child.once('message',back);child.once('error',fail);child.once('exit',exit);child.send(message,e=>{if(e)fail(e);});
    });}};
}
function initial(){return {history:{weeks:[],paid:[]},records:[],anchor:null};}
function identity(tenant,d,ref){return {tenantId:tenant,instanceId:d.nodeId,occurrence:'read/'+ref.name+'@'+ref.version};}
function bound(provider,w,ref){return operationBinding('read-release-manifest',{provider,upstream:w.version,consumer:ref});}
function verdict(tenant,provider,d,ref,lease,bytes){
  const w=d.context.window,doc=JSON.parse(bytes),range=doc.dependencies?.[provider]??null;
  assert.ok(bytes.length>0 && bytes.length<=65536);assert.equal(sha(bytes),ref.digest);
  assert.deepEqual([doc.name,doc.version],[ref.name,ref.version]);
  return {schema:'paired-declaration.v1',tenant,provider,upstream:w.version,ref,range,status:declarationStatus(range,w.version),
    sourceDecision:d.id,operation:lease.operationId,attempt:lease.attemptId};
}
function accept(state,w,raw,provider){
  if(!raw){
    assert.equal(w.candidates.length,0);
    state.history=appendReviewWeek(state.history,w,{receipt:null,chosen:null,label:null});return;
  }
  const row=JSON.parse(raw),d=row.decision,tenant='weekly-review/'+provider;
  assert.deepEqual(d,unpack(row.original));assert.deepEqual(d.context.window,w);assert.equal(row.previous,state.anchor);
  let label=null;
  if(row.grant){
    const g=row.grant,ref=w.candidates.find(c=>c.name===d.chosenModel),op=g.record;
    assert.equal(op.id,operationId(identity(tenant,d,ref)));assert.equal(op.binding,bound(provider,w,ref));
    assert.equal(op.state,'tool-completed');assert.equal(op.attempts[0].receiptId,d.id);
    const goal=verdict(tenant,provider,d,ref,{operationId:op.id,attemptId:op.attempts[0].id},Buffer.from(g.member,'base64'));
    assert.deepEqual(goal,unpack(g.goal));label=Number(goal.status==='excluded');
    state.records.push(op);
  }else assert.equal(d.chosenModel,'@skip');
  state.history=appendReviewWeek(state.history,w,{receipt:d.id,chosen:d.chosenModel,label});state.anchor=sha(raw);
}
function materialize(windows,rows,end,provider){
  const state=initial(),byIndex=new Map(rows.map(s=>[unpack(s).decision.context.window.index,s]));
  for(const w of windows.slice(0,end)){
    const s=byIndex.get(w.index);accept(state,w,s?Buffer.from(s,'base64'):null,provider);
  }
  return state;
}
function enrollment(stats){
  let target=null;
  for(const name of Object.keys(stats).sort()){
    if(stats[name].changed && (target===null || stats[name].futureGain>stats[target].futureGain+1e-12))target=name;
  }
  return target;
}
async function pathRun({provider,arm,windows,lo,hi,seed,root,data,intervention=null,restart=false}){
  const dir=fs.mkdtempSync(path.join(root,'branch-')), plannerDir=fs.mkdtempSync(path.join(root,'planner-'));
  const begin=performance.now(),cpu=process.cpuUsage(), segments=[];
  let state=structuredClone(seed),clock=0,actor=worker(plannerDir),restored=null;
  let ledger=new OperationLedger({now:()=>clock});ledger.restore({version:1,records:state.records});
  const tenant='weekly-review/'+provider, rows=[];
  async function close(){const {cpuMs}=await actor.send({stage:'close'});segments.push(cpuMs);await actor.stop();}
  try{
    for(const w of windows.slice(lo,hi)){
      if(restart && w.evaluation && lo===0 && !restored){
        await close();actor=worker(plannerDir);
        const loaded=[];
        for(const v of windows.slice(0,w.index))if(v.candidates.length)loaded.push(fs.readFileSync(path.join(dir,v.index+'.json')).toString('base64'));
        const recovered=materialize(windows,loaded,w.index,provider);
        assert.deepEqual(recovered,state);state=recovered;
        ledger=new OperationLedger({now:()=>clock});ledger.restore({version:1,records:state.records});
        restored={index:w.index,anchor:state.anchor};
      }
      if(!w.candidates.length){accept(state,w,null,provider);continue;}
      clock=w.at;
      const {plan,reasoningMs}=await actor.send({stage:'plan',window:w,history:state.history,arm,price:protocol.price});
      const purpose=intervention?.kind??'policy';
      const chosen=intervention?.choice??plan.chosen;
      const candidates=[...w.candidates.map(c=>c.name),'@skip'];
      const decisions=new CounterfactualDecisionLedger({clock:()=>clock,deliveryEnabled:false});
      const d=decisions.capture({nodeId:provider+'/'+w.at,taskType:'paid-review',policyVersion:protocol.version+'/'+arm+'/'+purpose,
        chosenModel:chosen,candidates,predictions:plan.predictions,behaviorProbabilities:Object.fromEntries(candidates.map(n=>[n,Number(chosen===n)])),
        context:{tenant,provider,window:w,price:protocol.price,modelChoice:plan.chosen,statistics:plan.statistics,mode:purpose},
        budget:{tokens:0,cost:protocol.price,wallClockMs:60000}});
      const dfile=path.join(dir,d.id+'.json');write(dfile,JSON.stringify(d));
      const ref=w.candidates.find(c=>c.name===chosen);
      let grant=null,waitingMs=0,actionMs=0,hit=false;
      if(ref){
        const t=performance.now(),lease=ledger.begin(identity(tenant,d,ref),bound(provider,w,ref));
        const wait=performance.now();const bytes=Buffer.from(data.members[ref.name+'@'+ref.version].bytes,'base64');
        waitingMs=performance.now()-wait;
        const member=path.join(dir,d.id+'.manifest');write(member,bytes);const actual=fs.readFileSync(member);
        const g=verdict(tenant,provider,d,ref,lease,actual);
        const op=ledger.finish(lease.operationId,lease.attemptId,'tool-completed',ref.digest,d.id);
        const goalPath=path.join(dir,d.id+'.goal');write(goalPath,JSON.stringify(g));
        const checked=fs.readFileSync(goalPath);assert.deepEqual(JSON.parse(checked),g);
        grant={record:op,member:actual.toString('base64'),goal:checked.toString('base64')};hit=g.status==='excluded';
        actionMs=performance.now()-t-waitingMs;
      }else assert.equal(chosen,'@skip');
      const costs={tokens:0,money:null,reasoningMs,waitingMs,actionMs};
      decisions.settle(d.taskType,{nodeId:d.nodeId,modelId:chosen,success:hit,quality:Number(hit),evidenceKind:grant?'tool-completed':'not-executed',costs},d.id);
      const row={previous:state.anchor,original:fs.readFileSync(dfile).toString('base64'),decision:d,grant,costs,settled:decisions.snapshot().records[0]};
      const journal=path.join(dir,w.index+'.json');write(journal,JSON.stringify(row));
      const raw=fs.readFileSync(journal);accept(state,w,raw,provider);rows.push(raw.toString('base64'));
    }
    await close();
    const usage=process.cpuUsage(cpu);
    return {rows,anchor:state.anchor,restored,hostWallMs:performance.now()-begin,hostCpuMs:(usage.user+usage.system)/1000,
      actorCpuMs:segments.reduce((a,b)=>a+b,0),seedAnchor:seed.anchor};
  }finally{await actor.stop();}
}
async function execute(provider,data,restart){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'paired-evidence-'));
  const rows=data.streams[provider],windows=rows.map((w,index)=>({index,at:w.at,version:w.version,
    remaining:rows.length-index,evaluation:w.at>Date.parse(protocol.split),candidates:w.candidates.map(([name,version])=>{
      const {digest,integrity}=data.members[name+'@'+version];return {name,version,digest,integrity};
    })}));
  const run=(arm,lo,hi,seed,extra={})=>pathRun({provider,arm,windows,lo,hi,seed,root,data,...extra});
  try{
    const policies={};
    for(const arm of protocol.arms)policies[arm]=await run(arm,0,windows.length,initial(),{restart});
    const forks=[],trunk=policies.myopic.rows;
    let next=0;
    for(const record of trunk){
      const d=unpack(record).decision,w=d.context.window,i=w.index;
      if(!w.evaluation || i<next || w.remaining<=protocol.horizon)continue;
      const target=enrollment(d.context.statistics);
      if(target===null)continue;
      next=i+1+protocol.horizon;
      const seed=materialize(windows,trunk,i,provider);
      const common=await run('myopic',i,i+1,seed,{intervention:{kind:'audit-read',choice:target}});
      const noPurchase=await run('myopic',i,i+1,seed,{intervention:{kind:'audit-skip',choice:'@skip'}});
      const after=structuredClone(seed),skipState=structuredClone(seed);
      accept(after,w,Buffer.from(common.rows[0],'base64'),provider);accept(skipState,w,Buffer.from(noPurchase.rows[0],'base64'),provider);
      const id=unpack(common.rows[0]).decision.id,blind=structuredClone(after);
      blind.history=withholdPaidLabel(after.history,id);
      const visible=await run('myopic',i+1,next,after),masked=await run('myopic',i+1,next,blind),skipped=await run('myopic',i+1,next,skipState);
      forks.push({index:i,target,rootDecision:d.id,sharedReceipt:id,common,noPurchase,visible,masked,skipped});
    }
    return {provider,policies,forks};
  }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:4});}
}
if(process.argv.includes('--bind')){
  write(path.join(here,'binding.json'),JSON.stringify(binding,null,2)+'\n');
}else{
  assert.deepEqual(binding,JSON.parse(read('binding.json')));
  const out=path.resolve(process.argv[2]??path.join(here,'runs'));fs.mkdirSync(out,{recursive:true});
  const data=JSON.parse(gunzipSync(read('inputs.json.gz')));
  for(const provider of Object.keys(protocol.streams)){
    const target=path.join(out,provider+'.json.gz');assert.ok(!fs.existsSync(target));
    const result=await execute(provider,data,!process.argv.includes('--uninterrupted'));
    write(target,gzipSync(JSON.stringify({...result,binding:sha(read('binding.json'))})));
    console.log(provider,'paired changes',result.forks.length);
  }
}
