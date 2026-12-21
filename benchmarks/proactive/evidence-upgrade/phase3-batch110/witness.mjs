// Re-run the B109 failure on its original inputs, changing only the specified
// action draw. Inspect two different purchasing rules under each identical tape.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname,resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const key='b74f9ba977d5f09f';
const original=new URL('../phase3-batch109/',import.meta.url);
const {values,draws}=JSON.parse(readFileSync(new URL('inputs.json',original))).cases.find(c=>c.key===key);
const {state}=JSON.parse(gunzipSync(readFileSync(new URL('traces/'+key+'-stopping.json.gz',original))));
assert.equal(draws[18][1],274407405509417);
assert.deepEqual(values[18],[820,820]);

async function run(rule,alternative){
  const root=mkdtempSync(join(tmpdir(),'b110-paired-'));
  try {
    mkdirSync(join(root,'input'));
    let at=10000;
    const revise=i=>state.config.scopes.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
      JSON.stringify({schema:'config.v1',revision:i,value:i?values[i-1][j]:1,unit:'ms'})));
    revise(0);
    const d=new FileChangeDomain({...state.config,root,now:()=>at,acquisitionRule:rule,
      information:rule?'value':'none',actionEntropy:{...state.config.actionEntropy,draw:(id,stage)=>{
        const j=Number(id.slice(7));
        return alternative&&j===18&&stage==='action'?2**47:draws[j][Number(stage==='action')];
      }}});
    let hits=0;
    const receipts=[],reads=[];
    for(const [i,r] of state.records.entries()){
      at=r.task.windowStart;
      const p=await d.plan(r.task);
      at=r.task.windowEnd;revise(i+1);
      await d.prepareAction(r.task.id);
      await d.execute(r.task.id,i%2?'prospective':'ordinary');
      const z=d.settle(r.task.id);
      const chosen=Number(z.decision.chosenModel.slice(1)),v=values[i][chosen];
      assert.equal(z.verdict.goalAchieved,v>=0&&v<=1000);
      if(i>=8)hits+=Number(z.verdict.goalAchieved);
      if(z.information.attempts)reads.push(i-8);
      receipts.push({before:p.decision.context.conditionalEvidence,chosen,hit:z.verdict.goalAchieved});
    }
    return {hits,receipts,reads};
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}

const result=[];
for(const alternative of [false,true]){
  const baseline=await run(undefined,alternative);
  const old=await run('one-read-stopping.v1',alternative);
  assert.equal(old.hits-baseline.hits,alternative?-1:2);
  const ref=await run('reference-read.v1',alternative);
  const full=await run('reference-all.v1',alternative);
  assert.deepEqual(full.reads,ref.reads);
  for(const [i,r] of ref.receipts.entries()){
    assert.deepEqual(r.before,baseline.receipts[i].before);
    if(!ref.reads.includes(i-8))assert.deepEqual(r,baseline.receipts[i]);
  }
  const summary=({hits,reads})=>({hits,reads});
  result.push({alternative,baseline:summary(baseline),stopping:summary(old),reference:summary(ref),allLabels:summary(full)});
}
console.log(JSON.stringify(result));
