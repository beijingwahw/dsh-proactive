// Exercise an actual policy revision before and after the first paid read.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';

for (const buy of [false,true]) {
  const root=mkdtempSync(join(tmpdir(),'b121-disable-'));
  try {
    let now=10000, draws=0;
    const scopes=['s0','s1'];
    mkdirSync(join(root,'input'));
    function write(revision,values){
      scopes.forEach((s,i)=>writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision,value:values[i],unit:'ms'})));
    }
    write(0,[1,1]);
    const options={root,tenantId:'rollback',scopes,seed:17,mode:'full',objective:'valid-config',
      forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
      conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
      acquisitionRule:'audit-mixture.v1',
      informationEntropy:{method:'host-uniform-48.v1',sourceId:'rollback-logging',draw:()=>{draws++;return 0;}},actionSampling:'epsilon-uniform-48.v1',
      actionEntropy:{method:'host-uniform-48.v1',sourceId:'rollback-test',
        draw:id=>{draws++;return id.startsWith('train')?0:2**47;}},now:()=>now};
    let domain=new FileChangeDomain(options);
    let spent=0;
    const disable={id:'disable-read',information:'none',expectedPreviousId:domain.currentInformationPolicy().id};
    function task(id,remainingTasks){
      return {id,phase:remainingTasks?'eval':'train',windowStart:now,windowEnd:now+1000,
        deadlineAt:now+2000,...(remainingTasks?{remainingTasks}:{})};
    }
    for(let i=0;i<8;i++){
      const id='train'+i;
      await domain.plan(task(id));
      assert.throws(()=>domain.activateInformationPolicy(disable),/closed tasks/);
      now+=1000;
      write(i+1,[i?42:-1,-1]);
      await domain.execute(id);
      assert.equal(domain.settle(id).verdict.goalAchieved,i>0);
      now+=2000;
    }
    if(buy){
      for(let i=0;i<15;i++){
        const id='opportunity'+i;
        const row=await domain.plan(task(id,16-i));
        const inspect=row.information.decision.chosenModel!=='none';
        now+=1000;
        write(i+9,inspect?[-1,42]:[i%2?42:-1,42]);
        await domain.prepareAction(id);
        assert.throws(()=>domain.activateInformationPolicy(disable),/closed tasks/);
        await domain.execute(id,'prospective');
        const r=domain.settle(id);
        now+=2000;
        if(inspect){
          assert.equal(r.information.attempts,1);
          spent++;
          break;
        }
      }
      assert.equal(spent,1);
    }
    const before=domain.snapshot();
    const count=draws;
    const files=readdirSync(join(root,'artifacts')).sort();
    assert.equal(domain.activateInformationPolicy(disable).information,'none');
    const saved=domain.snapshot();
    domain=new FileChangeDomain(options);
    assert.deepEqual(domain.snapshot(),saved);
    domain.activateInformationPolicy(disable);
    assert.deepEqual(domain.snapshot(),saved);
    for(const key of ['records','operations','learner']) assert.deepEqual(saved[key],before[key]);
    assert.equal(draws,count);
    assert.deepEqual(readdirSync(join(root,'artifacts')).sort(),files);
    const next=await domain.plan(task('next',24-before.records.length));
    assert.equal(next.information.policy,'none');
    assert.deepEqual(next.information.decision.candidates,['none']);
    assert.equal(next.information.decision.context.informationAllowance.spent,Number(buy));
    assert.equal(next.information.decision.context.auditOffer,undefined);
    write(1+before.records.length,[43,44]);
    now+=1000;
    await domain.execute('next','ordinary');
    const result=domain.settle('next');
    assert.equal(result.information.attempts,0);
    assert.equal(result.verdict.goalAchieved,true);
    assert.deepEqual(new FileChangeDomain(options).snapshot(),domain.snapshot());
    console.log(JSON.stringify({purchased:buy,disabled:true,attempts:result.information.attempts,restored:true}));
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
