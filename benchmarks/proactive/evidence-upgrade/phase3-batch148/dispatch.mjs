// Exercise the journal before the native operation exists. Reopen after
// dispatch, then settle and reopen once more, without rerunning the tool.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {TrialJournal} from '../../../../src/runtime/file-paired-trial-journal.ts';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import assert from 'node:assert/strict';

const prior=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));
for(const entry of ['ordinary','prospective']){
  const cfg={tenantId:'paired',series:entry,firstAt:10000,mode:'trial'};
  const root=mkdtempSync(join(tmpdir(),'trial-execute-'));
  const path=join(root,'journal.db');
  let db=new DatabaseSync(path);
  try{
    let j=TrialJournal.create(db,cfg,prior),now=cfg.firstAt,draws=0;
    const a=j.plan(now,1,0);
    mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
    function write(revision){
      for(const s of a.ordered)writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision,value:revision?910:1,unit:'ms'}));
    }
    write(0);
    const options={root,tenantId:cfg.tenantId,scopes:a.ordered,seed:17,mode:'full',objective:'valid-config',
      forecast:'task-window',information:'value',trainingInformation:'none',informationBudget:1,
      conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
      acquisitionRule:'margin-response.v1',actionSampling:'epsilon-uniform-48.v1',
      actionEntropy:{method:'host-uniform-48.v1',sourceId:'paired-stream',draw(){draws++;return 170}},now:()=>now};
    let d=new FileChangeDomain(options);
    d.activateInformationPolicy({id:'stream.no-read.v1',information:'none',
      expectedPreviousId:d.currentInformationPolicy().id});
    await d.plan({id:a.id,phase:'eval',windowStart:now,windowEnd:now+1000,deadlineAt:now+2000,remainingTasks:1});
    now+=1000;
    write(1);
    const ready=await d.prepareAction(a.id);
    assert.equal(draws,2);
    const binding=j.bind(a,d);
    function restart(){
      db.close();
      d=new FileChangeDomain({...options,actionEntropy:{...options.actionEntropy,draw(){throw Error('redraw')}}});
      db=new DatabaseSync(path);
      j=TrialJournal.open(db,cfg,prior,id=>{assert.equal(id,a.id);return d});
      assert.deepEqual(d.snapshot().records[0].decision,ready.decision);
    }
    restart();
    assert.equal(j.bind(a,d),binding);
    assert.throws(()=>j.prepare(a,d),/unresolved/);
    assert.equal(j.status().cursor,0);
    assert.equal(d.snapshot().operations.records.length,0);
    await d.execute(a.id,entry);
    restart();
    const [file]=readdirSync(join(root,'artifacts'));
    const bytes=readFileSync(join(root,'artifacts',file));
    await d.execute(a.id,entry==='ordinary'?'prospective':'ordinary');
    const row=d.settle(a.id);
    assert.ok(row.verdict.goalAchieved);
    const intent=j.prepare(a,d);
    assert.equal(intent.source.decisionId,ready.decision.id);
    restart();
    const result=j.commit(intent);
    restart();
    assert.deepEqual(j.commit(intent),result);
    assert.equal(j.status().cursor,1);
    assert.equal(j.status().spent,0);
    assert.equal(d.snapshot().operations.records[0].attempts.length,1);
    assert.deepEqual(readdirSync(join(root,'artifacts')),[file]);
    assert.deepEqual(readFileSync(join(root,'artifacts',file)),bytes);
    console.log(entry,'native restart before/after dispatch, shared action and one learned transition passed');
  }finally{
    db.close();
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
