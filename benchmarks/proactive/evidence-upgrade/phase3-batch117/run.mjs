// Run the packaged domain against real local inputs. No policy gets the
// scenario key, generator, labels, or future revisions via its task payload.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import assert from 'node:assert/strict';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const protocol = readFileSync(new URL('./inputs.json',import.meta.url));
assert.equal(hash(protocol),'3e760c394f3223f4c84c086bccde966ea3ebd848a99a02d4573460e13ddd4853');
const spec = JSON.parse(protocol);
// Post hoc paired repeat lives in a separate directory and never enters registered scoring.
const control=process.argv[4]==='repeat'||process.argv[3]==='repeat';
const arms=control?['first','omitted','passive']:spec.arms;
const scopes = ['s0','s1'], count = spec.train + spec.evaluate;
const out = resolve(process.argv[2]);
// Four independent processes, each runs all arms of seventeen or eighteen paths serially.
// CPU and elapsed time remain per process. No policy shares a domain.
const workers=4;
const shard=process.argv[3]===undefined||process.argv[3]==='repeat'?null:Number(process.argv[3]);
if(shard===null){
  mkdirSync(out);
  await Promise.all(Array.from({length:workers},async (_,index)=>{
    const worker=fork(new URL(import.meta.url),[out,String(index),...(control?['repeat']:[])],{windowsHide:true});
    const [code]=await once(worker,'exit');
    assert.equal(code,0);
  }));
}

function options(root, arm, draws, now) {
  const mode=['static','reset','frozen','shuffled'].includes(arm)?arm:'full';
  const rule=({learned:'archived-value.v1',masked:'archived-value.v1',passive:'archived-value.v1',
    first:'archived-first.v1',omitted:'archived-first.v1',shifted:'archived-shift.v1',safe:'temporal-safe.v1',
    responsive:'responsive-audit.v1'})[arm];
  const information=rule&&arm!=='passive'?'value':'none';
  const version='tracking-task-evidence.v1';
  return {root, tenantId:'task-series', scopes, seed:5931, mode, now, objective:'valid-config', forecast:'task-window',
    information, trainingInformation:'none', informationBudget:spec.budget.reads,
    conditionalMemory:{version,halfLifeTasks:8},
    ...(arm==='masked'||arm==='omitted'?{informationLearning:'action-only-feedback.v1'}:{}),
    ...(rule?{acquisitionRule:rule}:{}),
    ...(mode==='shuffled'?{feedbackAblation:'observed-scope-permutation.v1'}:{}),
    actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'common-draws',
      draw:(id,stage)=>draws[Number(id.slice(7))][stage==='prior'?0:1]}};
}

async function run(root,arm,scenario) {
  let at = 10000;
  const params = options(root,arm,structuredClone(scenario.draws),()=>at);
  const receipts = [], meters = [];
  function revise(revision, values) {
    for(const [j,s] of scopes.entries())writeFileSync(join(root,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision,value:revision===0?1:values[j],unit:'ms'}));
  }
  mkdirSync(join(root,'input'));
  revise(0,null);
  const start = performance.now(), cpu = process.cpuUsage();
  let domain = new FileChangeDomain(params);
  for(let i=0;i<count;i++){
    const id='window-'+i, windowStart=10000+i*3000, phase=i<spec.train?'train':'eval';
    at=windowStart;
    if(i===spec.train||i===spec.train+spec.evaluate/2){
      const checkpoint=domain.snapshot();
      domain=new FileChangeDomain(params);
      assert.deepEqual(domain.snapshot(),checkpoint);
    }
    const before=await domain.plan({id,phase,windowStart,windowEnd:at+1000,deadlineAt:at+2000,
      ...(phase==='eval'?{remainingTasks:count-i}:{})});
    const admission=JSON.stringify([before.decision,before.information.decision]);
    at+=1000;
    revise(i+1,scenario.values[i]);
    const prepared=await domain.prepareAction(id);
    assert.deepEqual(JSON.parse(admission),[prepared.priorDecision,prepared.information.decision]);
    receipts.push({admission,action:JSON.stringify(prepared.decision)});
    await domain.execute(id,i%2?'prospective':'ordinary');
    domain.settle(id);
    const used=process.cpuUsage(cpu);
    meters.push({user:used.user,system:used.system,wall:performance.now()-start});
  }
  const state = domain.snapshot();
  assert.deepEqual(new FileChangeDomain(params).snapshot(),state);
  const artifacts = Object.fromEntries(readdirSync(join(root,'artifacts')).map(file=>
    [file,readFileSync(join(root,'artifacts',file),'utf8')]));
  const trace={node:process.version,protocol:spec.protocol,inputs:hash(protocol),arm,key:scenario.key,meters,receipts,state,artifacts};
  writeFileSync(join(out,scenario.key+'-'+arm+'.json.gz'),gzipSync(JSON.stringify(trace)),{flag:'wx'});
}
for(const [index,scenario] of spec.cases.entries()){
  if(index%workers!==shard)continue;
  // Rotate wall-clock order across paths to avoid a constant cold-start advantage.
  for(let k=0;k<arms.length;k++){
    const arm=arms[(k+index)%arms.length];
    const root=mkdtempSync(join(tmpdir(),'b117-'));
    try {await run(root,arm,scenario);}
    finally {
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
  console.log(index+1,'paths persisted');
}
