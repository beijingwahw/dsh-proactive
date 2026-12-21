// Supplement only. Replay all B112 acquisitions and force one inspection
// at the first eligible window on every B113 x4 path. Never pool with the
// registered experiment. Verify goals from original revisions in the host.
import {FileChangeDomain} from '../../../../dist/index.mjs';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

async function replay(base,inputs,rule,force) {
  const root=mkdtempSync(join(tmpdir(),'b113-supplement-'));
  try {
    let now=10000;
    const write=files=>Object.entries(files).forEach(([scope,raw])=>
      writeFileSync(join(root,'input',scope+'.txt'),Buffer.from(raw,'base64')));
    mkdirSync(join(root,'input'));
    write(base.initial);
    const options={...base.config,root,now:()=>now,acquisitionRule:rule,information:force?'always':'value',
      actionEntropy:{...base.config.actionEntropy,draw:(id,stage)=>inputs.draws[Number(id.slice(7))][Number(stage==='action')]}};
    const d=new FileChangeDomain(options),actions=[],goals=[],reviews=[],queries=[];
    for(const [i,r] of base.records.entries()){
      const {task}=r;
      now=task.windowStart;
      const planned=await d.plan(task);
      now=task.windowEnd;
      write(r.observation.files);
      const a=await d.prepareAction(task.id);
      assert.deepEqual(a.decision.behaviorProbabilities,planned.decision.behaviorProbabilities);
      const cut=a.decision.context.actionDistribution.thresholds.s0;
      const j=Number(inputs.draws[i][1]>=cut);
      assert.equal(a.decision.chosenModel,'s'+j);
      await d.execute(task.id,i%2?'ordinary':'prospective');
      const row=d.settle(task.id);
      assert.deepEqual(row.observation.files,r.observation.files);
      const v=inputs.values[i][j];
      const expected=JSON.stringify({schema:'config.v1',revision:i+1,value:v,unit:'ms'});
      assert.equal(Buffer.from(row.observation.files['s'+j],'base64').toString(),expected);
      assert.equal(row.verdict.goalAchieved,v>=0&&v<=1000);
      if(!force&&rule==='neglected-evidence.v1'){
        assert.equal(a.decision.chosenModel,r.decision.chosenModel);
        assert.equal(a.information.decision.chosenModel,r.information.decision.chosenModel);
      }
      if(i<8)continue;
      if(a.information.attempts)queries.push([i-8,a.information.observation.scope]);
      actions.push(j);
      goals.push(Number(v>=0&&v<=1000));
      reviews.push(planned.decision.context.readReview?.reason??null);
    }
    assert.deepEqual(new FileChangeDomain(options).snapshot(),d.snapshot());
    return {total:goals.reduce((n,v)=>n+v,0),queries,actions,goals,reviews};
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}

const paths=[];
for(const force of [false,true]){
  const dir=new URL(force?'./':'../phase3-batch112/',import.meta.url);
  const read=file=>readFileSync(new URL(file,dir));
  const inputs=JSON.parse(read('inputs.json'));
  const cases=JSON.parse(read('protocol.json')).cases;
  for(const [i,c] of cases.entries()){
    if(force&&c.cohort!=='timeout-x4')continue;
    const file='traces/'+c.key+(force?'-retained':'-diagnostic')+'.json.gz';
    const base=JSON.parse(gunzipSync(read(file))).state;
    if(!force&&!base.records.some(r=>r.information.attempts))continue;
    const results={};
    for(const name of ['retained','expire','validate','audited']){
      const rule=name==='retained'?'neglected-evidence.v1':name+'-read.v1';
      const r=results[name]=await replay(base,inputs.cases[i],rule,force);
      assert.deepEqual(r.queries,results.retained.queries);
      const stop=r.queries.length?r.queries[0][0]+1:16;
      assert.deepEqual(r.actions.slice(0,stop),results.retained.actions.slice(0,stop));
    }
    paths.push({key:c.key,cohort:c.cohort,force,results});
  }
}
console.log(JSON.stringify({classification:'retrospective B112 purchases and forced B113 x4 reads only',paths}));