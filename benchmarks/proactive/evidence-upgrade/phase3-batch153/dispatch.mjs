// Exercise power-loss boundaries on a paid inspection that changes the action.
// Toy files are mechanism fixtures and never enter reported utility.
import {RecoveryJournal} from '../../../../src/runtime/file-paired-recovery-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import assert from 'node:assert/strict';

const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
for(const entry of ['ordinary','prospective']){
  const root=mkdtempSync(join(tmpdir(),'reference-dispatch-'));
  const cfg={tenantId:'paired',series:entry,firstAt:10000,mode:'full'};
  const file=join(root,'journal.sqlite');
  let db=new DatabaseSync(file);
  try{
    let j=RecoveryJournal.create(db,cfg,prior);
    const previous=new Map();
    for(let i=0;i<=32;i++){
      let now=10000+3000*i;
      const a=j.plan(i<32?i%2:0);
      assert.equal(a.enable,i===32);
      const dir=join(root,String(i));
      mkdirSync(join(dir,'input'),{recursive:true});
      const write=revision=>a.ordered.forEach((role,k)=>{
        const value=revision===0?1:i===32?(k?920:1140):1200;
        writeFileSync(join(dir,'input',role+'.txt'),JSON.stringify({schema:'config.v1',revision,value,unit:'ms'}));
      });
      const options={root:dir,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',objective:'valid-config',
        forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
        conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
        acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
        actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw:()=>2**47},now:()=>now};
      write(0);
      let d=new FileChangeDomain(options);
      if(!a.enable)d.activateInformationPolicy({id:'stream.no-read.v1',information:'none',
        expectedPreviousId:d.currentInformationPolicy().id});
      await d.plan({id:a.id,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,remainingTasks:1});
      now+=1000;write(1);
      const ready=await d.prepareAction(a.id);
      const restart=()=>{
        db.close();
        d=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw(){throw Error('redraw')}}});
        db=new DatabaseSync(file);
        j=RecoveryJournal.open(db,cfg,prior,id=>id===a.id?d:previous.get(id));
        assert.deepEqual(d.snapshot().records[0].decision,ready.decision);
      };
      if(a.enable){
        assert.equal(d.snapshot().operations.records.length,1);
        restart();
        assert.deepEqual(j.plan(0),a);
        assert.equal(d.snapshot().operations.records.length,1);
      }
      const key=j.bind(a,d);
      if(a.enable){
        restart();
        assert.equal(j.bind(a,d),key);
        assert.throws(()=>j.settle(a,d),/unverified/);
        assert.equal(j.status().cursor,32);
      }
      await d.execute(a.id,entry);
      if(a.enable){
        restart();
        const artifacts=()=>Object.fromEntries(readdirSync(join(dir,'artifacts')).map(out=>
          [out,readFileSync(join(dir,'artifacts',out))]));
        const before=artifacts();
        assert.equal(Object.keys(before).length,2);
        await d.execute(a.id,entry==='ordinary'?'prospective':'ordinary');
        assert.deepEqual(artifacts(),before);
      }
      d.settle(a.id);
      if(a.enable){
        db.exec('PRAGMA query_only=ON');
        assert.throws(()=>j.settle(a,d));
        assert.throws(()=>j.status(),/reopen/);
        restart();
        assert.equal(j.status().cursor,32);
        assert.equal(d.snapshot().records[0].verdict.goalAchieved,true);
      }
      const result=j.settle(a,d);
      if(a.enable){
        restart();
        assert.deepEqual(j.settle(a,d),result);
        assert.equal(a.misses,32);
        assert.equal(a.patrol,true);
        assert.equal(result.state.misses,0);
        assert.equal(result.state.last,1-a.first);
        assert.equal(result.state.symbol,a.first?2:1);
        assert.equal(result.state.inferred,false);
        assert.equal(result.fact.hit,true);
        assert.equal(result.state.used,true);
        assert.equal(result.fact.chosen,1-a.first);
        assert.equal(j.status().cursor,33);
        assert.equal(j.status().spent,1);
        const ops=d.snapshot().operations.records;
        assert.deepEqual(ops.map(r=>r.state).sort(),['effect-confirmed','goal-verified']);
        assert.deepEqual(ops.map(r=>r.attempts.length),[1,1]);
      }
      previous.set(a.id,d);
    }
    console.log(entry,'restored original inspection and changed action, 1 attempt each, 1 settled update');
  }finally{
    db.close();
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
