// Independent reconstruction from pre-action tapes and frozen synthetic tasks.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {partitionPanels} from './file-partition-panel.mjs';
import {train,scoreControl} from './review-file-evidence-reliability.mjs';

const root=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/',import.meta.url);
const load=file=>JSON.parse(readFileSync(new URL(file,root),'utf8'));
const design={
  kind:'post-hoc synthetic simulation',version:'coupled-task-evidence.v1',halfLifeTasks:4,
  panelSha256:'3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b',
  controls:{
    full:'Update the coupled memory with the observed goal for the selected role.',
    frozen:'Freeze the one-step forecast at the end of training.',
    reset:'Reinitialize both event and conditional memory before each evaluation action.',
    shuffled:'Attribute the observed goal to the opposite role. Never observe its label.',
    static:'Freeze as above and lock the preferred role. Exploration draws still apply.',
  },
  scope:'Separate diagnostic of existing coupled memory. These are not partition ablations or promotion gates.',
  protocol:'Shared 32-task source and 36 evaluation tasks per row. Same action draws, no optional inspections. Mirrored rows are dependent.',
  unit:'Work credits. Gain 10 per goal. Per task charge 0.2 reasoning, 0.1 waiting, 1 action, 0.4 verification, plus 0.5 on failure. Net excludes training. Total includes training.',
  tape:'P(goal a), P(goal b), sampled action, no inspection (-), P(sample a), action draw. Brier is the mean squared error for the sampled action before observing its goal.',
  syntheticOnly:true,independentRows:false,identifiableCausalEffect:false,automaticPromotion:false
};
const policies=Object.keys(design.controls);
const byPolicy=fn=>Object.fromEntries(policies.map(p=>[p,fn(p)]));
const round=x=>Number(x.toFixed(9));
const sum=(rows,key)=>round(rows.reduce((acc,r)=>acc+r[key],0));

function scoreRow(row,record){
  const {id,training,tapes,...extra}=record;
  assert.deepEqual(extra,{});
  assert.equal(id,row.id);
  assert.deepEqual(Object.keys(tapes).sort(),[...policies].sort());
  const source=train(row,training);
  const scores=byPolicy(policy=>scoreControl(row,source,policy,tapes[policy]));
  // No changes in the context throughout evaluation, so locking the preferred
  // role must reproduce the frozen policy, including exploratory actions.
  assert.deepEqual(tapes.frozen,tapes.static);
  return {id,scores};
}
function aggregate(rows){
  const totals=byPolicy(policy=>{
    const data=rows.map(r=>r.scores[policy]);
    const sums=Object.fromEntries(['trainGoals','trainNet','goals','reads','net','total'].map(k=>[k,sum(data,k)]));
    const brier=round(data.reduce((s,r)=>s+r.squaredError,0)/(36*data.length));
    return {...sums,brier};
  });
  const fullMinus=Object.fromEntries(policies.slice(1).map(p=>[p,round(totals.full.net-totals[p].net)]));
  return {rows:rows.length,totals,fullMinus};
}
function replay(batches,{panels,templates,sha256}){
  assert.equal(sha256,design.panelSha256);
  assert.equal(batches.length,panels.length);
  const scores=panels.map((rows,i)=>{
    assert.equal(batches[i].length,rows.length);
    return rows.map((row,j)=>scoreRow(row,batches[i][j]));
  });
  const all=scores.flat();
  const mechanisms=Object.fromEntries(templates.map(({key,ids})=>[key,aggregate(all.filter(r=>ids.includes(r.id)))]));
  const summary={...aggregate(all),panels:scores.map(aggregate),mechanisms};
  return {design,batches,summary};
}
export function reviewControls(batches){
  return replay(batches,partitionPanels());
}

function verify(data,tasks){
  const result=replay(data.batches,tasks);
  assert.deepEqual(data,result);
  const main=load('simulation.json');
  assert.equal(main.sha256,design.panelSha256);
  const source=batches=>batches.map(rows=>rows.map(({id,training})=>({id,training})));
  assert.deepEqual(source(data.batches),source(main.batches));
  return result.summary;
}
export function checkControls(){
  const tasks=partitionPanels();
  const data=load('controls.json');
  const summary=verify(data,tasks);
  const mutations=[
    r=>r.training[0][0]=1,
    r=>r.tapes.reset[0][0]=.5,
    r=>r.tapes.full[0][2]=r.tapes.full[0][2]==='a'?'b':'a',
    r=>r.tapes.shuffled[0][3]='a',
    r=>r.tapes.static[0][4]=null,
    r=>r.tapes.frozen[0][5]++,
    r=>r.tapes.full.pop(),
    r=>r.tapes.shuffled=r.tapes.full,
    r=>delete r.tapes.frozen,
  ];
  for(const [i,change] of mutations.entries()){
    const row=structuredClone(data.batches[0][0]);
    change(row);
    assert.throws(()=>scoreRow(tasks.panels[0][0],row),'accepted control tape mutation '+i);
  }
  const altered=structuredClone(summary);
  altered.totals.full.net++;
  assert.throws(()=>verify({...data,summary:altered},tasks),'accepted altered control score');
  return {status:'PASS',design,summary,mutations:mutations.length+1};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  console.log(JSON.stringify(checkControls()));
}
