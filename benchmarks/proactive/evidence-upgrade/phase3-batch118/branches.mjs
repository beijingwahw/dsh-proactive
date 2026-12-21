// Exhaustive two-decision check on a real restored prefix and real file
// revisions. Every grid interval is represented, including both tails.
import { FileChangeDomain } from '../../../../dist/index.mjs';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, cpSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';

const scopes=['s0','s1'],grid=2**48;
const cuts=[0,Math.floor(grid/20),Math.floor(19*grid/20),grid];
const modes={guard:'reference-suffix.v1',free:'suffix-free.v1',passive:null};
const dir=mkdtempSync(join(tmpdir(),'suffix-proof-'));
function write(root,i,values){
  scopes.forEach((s,k)=>writeFileSync(join(root,'input',s+'.txt'),
    JSON.stringify({schema:'config.v1',revision:i,value:values[k]?42:-1,unit:'ms'})));
}
function env(root,mode,draws){
  let now=10000;
  const opts={root,tenantId:'proof',scopes,seed:17,mode:'full',objective:'valid-config',
    forecast:'task-window',information:modes[mode]?'value':'none',trainingInformation:'none',informationBudget:1,
    conditionalMemory:{version:'tracking-task-evidence.v1',halfLifeTasks:8},
    ...(modes[mode]?{acquisitionRule:modes[mode]}:{}),actionSampling:'epsilon-uniform-48.v1',
    actionEntropy:{method:'host-uniform-48.v1',sourceId:'fixed-interval',
      draw:(id,stage)=>stage==='prior'?grid-1:draws[Number(id.slice(1))]},now:()=>now};
  const domain=new FileChangeDomain(opts);
  return async(i,y)=>{
    const id='t'+i;
    now=10000+i*3000;
    const window=await domain.plan({id,phase:i<4?'train':'eval',windowStart:now,windowEnd:now+1000,
      deadlineAt:now+2000,...(i>=4?{remainingTasks:7-i}:{})});
    const threshold=window.decision.context.actionDistribution.thresholds.s0;
    assert.ok(cuts.slice(1,3).includes(threshold));
    now+=1000;
    write(root,i+1,y);
    await domain.prepareAction(id);
    await domain.execute(id,i%2?'prospective':'ordinary');
    const row=domain.settle(id);
    const j=scopes.indexOf(row.decision.chosenModel);
    assert.equal(row.verdict.goalAchieved,Boolean(y[j]));
    assert.equal(row.decision.context.actionRandomization.numerator,draws[i]);
    return {action:j,hit:Number(y[j]),threshold,reason:row.decision.context.suffix?.reason??null};
  };
}
const labels=[[0,0],[0,1],[1,0],[1,1]];
let checked=0,protectedCalls=0,freeLosses=0,benefits=0;
const origins={},sum={guard:0n,free:0n,passive:0n};
let example;
try{
  for(const mode of Object.keys(modes)){
    const root=join(dir,mode);
    mkdirSync(join(root,'input'),{recursive:true});
    write(root,0,[1,1]);
    const run=env(root,mode,[0,0,0,0,grid/2]);
    for(let i=0;i<4;i++)await run(i,[Number(i>0),0]);
    origins[mode]=await run(4,[0,1]);
    assert.equal(origins[mode].hit,Number(mode!=='passive'));
  }
  for(const y of labels)for(let i=0;i<3;i++){
    const first={};
    for(const mode of Object.keys(modes)){
      const root=join(dir,'first-'+y.join('')+i+mode);
      cpSync(join(dir,mode),root,{recursive:true});
      first[mode]={root,step:await env(root,mode,{5:cuts[i]})(5,y)};
    }
    assert.equal(first.guard.step.action,first.free.step.action);
    for(const z of labels)for(let j=0;j<3;j++){
      const weight=BigInt(cuts[i+1]-cuts[i])*BigInt(cuts[j+1]-cuts[j]);
      const hits={},last={};
      for(const mode of Object.keys(modes)){
        const root=join(dir,'final-'+checked+mode);
        cpSync(first[mode].root,root,{recursive:true});
        last[mode]=await env(root,mode,{6:cuts[j+1]-1})(6,z);
        hits[mode]=origins[mode].hit+first[mode].step.hit+last[mode].hit;
        sum[mode]+=weight*BigInt(hits[mode]);
      }
      if(last.guard.reason==='protect')protectedCalls++;
      if(first.passive.step.hit>first.guard.step.hit){
        assert.equal(last.guard.reason,'protect');
        assert.equal(last.guard.threshold,last.passive.threshold);
        assert.equal(last.guard.action,last.passive.action);
      }
      if(hits.free<hits.passive){
        freeLosses++;
        example??={y,z,i,j,hits};
      }
      if(hits.guard>hits.passive+1)benefits++;
      assert.ok(hits.guard>=hits.passive);
      checked++;
    }
  }
  assert.equal(checked,144);
  assert.ok(benefits>0&&freeLosses>0&&protectedCalls>0);
  const result={checked,protectedCalls,freeLosses,benefits,example,
    totals:Object.fromEntries(Object.entries(sum).map(([k,n])=>[k,String(n)])),denominator:String(16n*BigInt(grid)**2n)};
  const url=new URL('./branches.json',import.meta.url);
  if(process.argv.includes('--record'))writeFileSync(url,JSON.stringify(result,null,2),{flag:'wx'});
  else assert.deepEqual(result,JSON.parse(readFileSync(url)));
  console.log(JSON.stringify(result));
}finally{
  assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
  rmSync(dir,{recursive:true,force:true});
}
