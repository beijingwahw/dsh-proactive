import {createHash} from 'node:crypto';
const tape=Array(96).fill(1),coinCommitment=createHash('sha256').update(JSON.stringify(tape)).digest('hex');
// Synthetic crash and acknowledgement tests. Two tasks, one shared inspection.
import { FileChangeDomain } from '../../../../src/runtime/file-change-domain.ts';
import { InspectionExperiment } from '../../../../src/runtime/file-inspection-experiment.ts';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import assert from 'node:assert/strict';
const priorTable=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const roles=['s0','s1'];
const cfg={tenantId:'paired',series:'faults',firstAt:10000,mode:'randomized',coinCommitment,streams:['a','b']};
const home=mkdtempSync(join(tmpdir(),'inspection-crash-'));
const path=join(home,'events.sqlite'),domains=new Map(),load=id=>domains.get(id);
let db=new DatabaseSync(path);
try{
  let queue=InspectionExperiment.create(db,cfg,priorTable,tape);
  const open=()=>InspectionExperiment.open(db,cfg,priorTable,tape,load);
  const restart=()=>{db.close();db=new DatabaseSync(path);queue=open()};
  function fault(f){
    db.exec('PRAGMA query_only=ON');
    assert.throws(f);
    assert.throws(()=>queue.status(),/reopen/);
    restart();
  }
  for(let i=0;i<=33;i++){
    const orders=i<32?[i%2,i%2]:[0,0];
    const challenge=i>=32;
    if(challenge)fault(()=>queue.plan(orders));
    const stale=challenge?open():null;
    const batch=queue.plan(orders);
    if(challenge){
      assert.equal(batch.tasks.filter(x=>x.enable).length,1);
      assert.throws(()=>stale.plan(orders),/stale/);
      restart();
      assert.deepEqual(queue.plan(orders),batch);
      assert.throws(()=>queue.plan([1,1]));
      assert.throws(()=>queue.commit(batch.key),/incomplete/);
    }
    for(const j of [1,0]){
      const a=batch.tasks[j],root=join(home,a.id);
      mkdirSync(root);
      let now=a.at;
      const c={values:{[i]:challenge?(a.ordered[0]==='s0'?[1200,900]:[900,1200]):[1200,1200]},
        draws:{[i]:[2**47,2**47]}};
        mkdirSync(join(root,'input'));
        const write=(revision,values)=>roles.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
          JSON.stringify({schema:'config.v1',revision,value:values[j],unit:'ms'})));
        write(0,[1,1]);
        const [prior,action]=c.draws[i];
        const options={root,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',objective:'valid-config',
          forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
          conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
          acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
          actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:(_,stage)=>stage==='prior'?prior:action},now:()=>now};
        let domain=new FileChangeDomain(options);
        if(!a.enable)domain.activateInformationPolicy({id:'stream.no-read.v1',information:'none',
          expectedPreviousId:domain.currentInformationPolicy().id});
        const id=a.id;
        const admitted=await domain.plan({id,phase:'eval',windowStart:now,windowEnd:now+1000,
          deadlineAt:now+2000,remainingTasks:1});
        const before=JSON.stringify([admitted.decision,admitted.information.decision]);
        now+=1000;
        write(1,c.values[i]);
        const ready=await domain.prepareAction(id);
        const decision=JSON.stringify(ready.decision);
        domains.set(id,domain);
        const recoverDomain=()=>{
          domain=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw:()=>{throw Error('redraw')}}});
          domains.set(id,domain);
          restart();
        };
        if(challenge){
          recoverDomain();
          assert.throws(()=>queue.bind({...a,enable:!a.enable},j,domain));
          assert.throws(()=>queue.bind(a,1-j,domain));
          fault(()=>queue.bind(a,j,domain));
        }
        const key=queue.bind(a,j,domain);
        if(challenge){
          recoverDomain();
          assert.equal(queue.bind(a,j,domain),key);
          assert.throws(()=>queue.settle(a,j,domain),/missing native/);
        }
        const entry=i%2?'prospective':'ordinary';
        await domain.execute(id,entry);
        if(challenge){
          recoverDomain();
          const files=()=>Object.fromEntries(readdirSync(join(root,'artifacts')).map(k=>[k,readFileSync(join(root,'artifacts',k))]));
          const before=files();
          assert.equal(Object.keys(before).length,1+Number(a.enable));
          await domain.execute(id,i%2?'ordinary':'prospective');
          assert.deepEqual(files(),before);
        }
        domain.settle(id);
        if(challenge){
          fault(()=>queue.settle(a,j,domain));
          assert.equal(queue.status().cursor,i);
          assert.equal(queue.status().spent,i-32);
          assert.ok(domain.snapshot().operations.records.every(x=>x.attempts.length===1));
        }
        const fact=queue.settle(a,j,domain);
        if(challenge){
          assert.equal(fact.hit,a.enable);
          recoverDomain();
          assert.deepEqual(queue.settle(a,j,domain),fact);
          if(j===1)assert.throws(()=>queue.commit(batch.key),/incomplete/);
        }
    }
    if(challenge){
      fault(()=>queue.commit(batch.key));
      assert.equal(queue.status().cursor,i);
      assert.deepEqual(queue.status().verified,[1,0]);
    }
    const result=queue.commit(batch.key);
    if(challenge){
      restart();
      assert.deepEqual(queue.commit(batch.key),result);
      assert.equal(queue.status().spent,i-31);
      assert.equal(result.samples[batch.plan.selected].disclosed,true);
      assert.ok(result.samples.every(e=>!e.hit));
    }
  }
  assert.throws(()=>InspectionExperiment.open(db,{...cfg,streams:['b','a']},priorTable,tape,load));
  assert.throws(()=>InspectionExperiment.open(db,{...cfg,tenantId:'other'},priorTable,tape,load));
  assert.throws(()=>InspectionExperiment.open(db,{...cfg,mode:'round'},priorTable,tape,load));
  assert.throws(()=>InspectionExperiment.open(db,cfg,priorTable,tape.map(()=>2),load));
  db.exec('BEGIN');
  db.exec('DELETE FROM trial_log WHERE seq=12');
  assert.throws(open);
  db.exec('ROLLBACK');
  db.exec("UPDATE trial_log SET payload='{}' WHERE seq=4");
  assert.throws(open);
  console.log('Power loss, partial out-of-order evidence, stale writer, wrong tenant and log damage tested.');
}finally{
  db.close();
  assert.equal(dirname(resolve(home)),resolve(tmpdir()));
  rmSync(home,{recursive:true,force:true});
}
