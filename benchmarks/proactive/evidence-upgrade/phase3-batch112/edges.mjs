// Exercise the deployed revision port and duplicate feedback on the first
// public x4 purchase. These branches do not participate in the scores.
import {FileChangeDomain} from '../../../../dist/index.mjs';
import {gunzipSync} from 'node:zlib';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import assert from 'node:assert/strict';

const json=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const key=json('scores.json').paths.find(p=>p.cohort==='timeout-x4'&&p.pairs.diagnostic.extra).key;
const inputs=json('inputs.json').cases.find(c=>c.key===key);
const {state}=JSON.parse(gunzipSync(readFileSync(new URL('traces/'+key+'-diagnostic.json.gz',import.meta.url))));
const k=state.records.findIndex(r=>r.information.attempts);
const target=state.records[k].information.observation.scope;
assert.ok(k>8&&k<22);

async function run(branch){
  const root=mkdtempSync(join(tmpdir(),'b112-edge-'));
  try{
    mkdirSync(join(root,'input'));
    const write=files=>state.config.scopes.forEach(s=>writeFileSync(join(root,'input',s+'.txt'),Buffer.from(files[s],'base64')));
    write(state.initial);
    let now=10000;
    const options={...state.config,root,now:()=>now,actionEntropy:{...state.config.actionEntropy,draw:(id,stage)=>{
      const i=Number(id.slice(7));
      if(branch==='duplicate'&&i===k&&stage==='action')return target==='s0'?0:2**48-1;
      return inputs.draws[i][Number(stage==='action')];
    }}};
    let domain=new FileChangeDomain(options);
    const restart=()=>{
      const before=domain.snapshot();
      domain=new FileChangeDomain(options);
      assert.deepEqual(domain.snapshot(),before);
    };
    const disable=()=>domain.activateInformationPolicy({id:'diagnostic-off',information:'none',
      expectedPreviousId:domain.currentInformationPolicy().id});
    for(let i=0;i<=k+1;i++){
      const {task,observation}=state.records[i];
      now=task.windowStart;
      if(i===k&&branch==='rollback'){
        disable();
        restart();
        assert.equal(domain.currentInformationPolicy().information,'none');
      }
      const p=await domain.plan(task);
      if(i===k&&branch==='duplicate')assert.throws(disable);
      if(i>=k&&branch==='rollback')assert.deepEqual(p.information.decision.candidates,['none']);
      now=task.windowEnd;
      write(observation.files);
      if(i===k-1&&branch==='unchanged'){
        const chosen=p.decision.context.actionDistribution.preferred;
        // Preserve the selected revision, so no conditional verdict is available.
        const file=state.records[i].decision.chosenModel;
        assert.equal(file,chosen);
        writeFileSync(join(root,'input',file+'.txt'),Buffer.from(p.baseline[file],'base64'));
      }
      const a=await domain.prepareAction(task.id);
      if(i===k&&branch==='duplicate'){
        assert.equal(a.decision.chosenModel,target);
        assert.equal(a.information.attempts,1);
        assert.equal(a.information.observation.scope,target);
      }
      if(i===k&&branch==='unchanged')assert.equal(p.information.decision.context.futureLabel.enabled,false);
      await domain.execute(task.id,'ordinary');
      const r=domain.settle(task.id);
      if(i===k-1&&branch==='unchanged')assert.equal(r.verdict.conditionalEligible,false);
      if(i===k){
        if(branch==='duplicate'){
          const memory=domain.snapshot().learner.conditionalMemory;
          assert.deepEqual(Object.keys(memory.observed),[target]);
          const sum=Object.values(memory.arms).reduce((n,m)=>n+m.successes+m.failures,0);
          assert.equal(sum,k+1);
          disable();
        }else assert.equal(a.information.attempts,0);
        restart();
      }
    }
    const cp=domain.snapshot();
    if(branch!=='unchanged')assert.equal(cp.records.at(-1).information.attempts,0);
    if(branch==='duplicate')assert.equal(cp.records.at(-1).priorDecision.context.informationAllowance.remaining,0);
    restart();
    console.log(branch,'passed');
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
for(const name of ['rollback','duplicate','unchanged'])await run(name);
