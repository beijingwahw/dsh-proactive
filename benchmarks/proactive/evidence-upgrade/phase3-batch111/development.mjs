// Development counterexamples only. Reuse the original B110 tasks, file
// revisions, and both draws. Keep them out of the registered B111 scores.
import {FileChangeDomain} from '../../../../dist/index.mjs';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const dir=new URL('../phase3-batch110/',import.meta.url);
const inputs=JSON.parse(readFileSync(new URL('inputs.json',dir)));
const spec=JSON.parse(readFileSync(new URL('protocol.json',dir)));
const original=(key,arm)=>JSON.parse(gunzipSync(readFileSync(new URL('traces/'+key+'-'+arm+'.json.gz',dir)))).state;
async function run(c,model,read){
  const base=original(c.key,read?'reference':'no-query');
  const root=mkdtempSync(join(tmpdir(),'b111-cases-'));
  try{
    let at=10000;
    mkdirSync(join(root,'input'));
    const revise=i=>base.config.scopes.forEach((s,j)=>writeFileSync(join(root,'input',s+'.txt'),
        JSON.stringify({schema:'config.v1',revision:i,value:i?c.values[i-1][j]:1,unit:'ms'})));
    revise(0);
    const d=new FileChangeDomain({...base.config,root,now:()=>at,
        conditionalMemory:{version:model+'-task-evidence.v1',halfLifeTasks:8},
        actionEntropy:{...base.config.actionEntropy,draw:(id,stage)=>c.draws[Number(id.slice(7))][Number(stage==='action')]}});
    const choices=[],preferred=[],hits=[],reads=[];
    for(const [i,prev] of base.records.entries()){
      at=prev.task.windowStart;
      const p=await d.plan(prev.task);
      at=prev.task.windowEnd;revise(i+1);
      await d.prepareAction(prev.task.id);
      await d.execute(prev.task.id,i%2?'prospective':'ordinary');
      const row=d.settle(prev.task.id);
      assert.deepEqual(row.observation.files,prev.observation.files);
      const a=Number(row.decision.chosenModel.slice(1)),v=c.values[i][a];
      assert.equal(row.verdict.goalAchieved,v>=0&&v<=1000);
      if(model==='switching'){
        assert.deepEqual(row.decision.predictions,prev.decision.predictions);
        assert.equal(row.decision.chosenModel,prev.decision.chosenModel);
        assert.equal(row.information.decision.chosenModel,prev.information.decision.chosenModel);
      }
      if(i<8)continue;
      if(row.information.attempts)reads.push(i-8);
      choices.push(a);
      preferred.push(Number(p.decision.context.actionDistribution.preferred.slice(1)));
      hits.push(Number(row.verdict.goalAchieved));
    }
    return {total:hits.reduce((a,b)=>a+b,0),choices,preferred,hits,reads};
  }finally{
    assert.equal(dirname(resolve(root)),resolve(tmpdir()));
    rmSync(root,{recursive:true,force:true});
  }
}
const paths=[];
for(const [i,c] of inputs.cases.entries()){
  const s=spec.cases[i];
  if(s.scale!==4||s.pair.join(',')!=='1,2')continue;
  const baseline=original(c.key,'static').records.slice(8);
  const fixed=baseline.filter(r=>r.verdict.goalAchieved).length;
  const reference=await run(c,'switching',true);
  const tracking=await run(c,'tracking',true);
  const passive=await run(c,'tracking',false);
  const pooled=await run(c,'pooled',false);
  assert.deepEqual(tracking.preferred,passive.preferred);
  // Post-hoc one-draw sensitivity, same opportunity in all three blocks.
  // Both first actions must be scored against the original file bytes.
  const probe=structuredClone(c);
  probe.draws[8][1]=2**48-1;
  const firstRight=await run(probe,'tracking',true);
  assert.equal(firstRight.choices[0],1);
  assert.deepEqual(firstRight.preferred[0],tracking.preferred[0]);
  paths.push({key:c.key,block:s.block,fixed,reference,tracking,passive,pooled,firstRight});
}
assert.deepEqual(paths.map(p=>p.reference.total-p.fixed),[-1,-1,-2]);
console.log(JSON.stringify({classification:'B110 development cases only',paths}));
