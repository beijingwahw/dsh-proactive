// Run: node scripts/verify-file-partition-study.mjs
// Recompute both the old diagnostic and the disjoint confirmation. No
// imports of the policy, execution runtime or simulation code.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {jointPanels} from './file-joint-panel.mjs';
import {reservePanels} from './file-partition-reserve-panel.mjs';
import {independentGroups} from './file-partition-iid-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';
import {checkForks} from './check-file-partition-forks.mjs';
import {checkControls} from './check-file-partition-controls.mjs';
import {train} from './review-file-evidence-reliability.mjs';
import {actionChanges,sequence,summarize} from './review-file-joint-action.mjs';

const modes={partition:'partition',free:'partition',frozen:'partitionSource',fixed:'partitionFixed',
  stable:'partitionStable',baseline:'contingent',baselineFree:'contingent',prior:'contingentSource',priorFree:'contingentSource'};
const confirmed=Object.keys(modes);
const allModes={...modes,masked:'partition',reserve:'partitionReserve'};
const blind=['free','baselineFree','priorFree'];
const pairs={primary:['partition','baseline'],transfer:['partition','prior'],acquisition:['partition','free'],
  online:['partition','frozen'],adaptive:['partition','fixed'],drift:['partition','stable'],
  passive:['free','baselineFree'],previousAcquisition:['baseline','baselineFree'],
  previousOnline:['baseline','prior'],previousFrozenAcquisition:['prior','priorFree']};
const required=['primary','transfer','acquisition','online','adaptive','drift'];
const keys=(data,names)=>assert.deepEqual(Object.keys(data).sort(),[...names].sort());
function check(row,run,arms,disk){
  keys(run,['id','training','scores']);
  assert.equal(run.id,row.id);
  keys(run.scores,arms);
  const prior=train(row,run.training);
  const evaluated={};
  for(const arm of arms){
    keys(run.scores[arm],['tape']);
    const {tape}=run.scores[arm];
    const result=sequence(row,prior,arm,tape,allModes[arm],!blind.includes(arm),arm==='masked');
    assert.equal(result.duplicate,0);
    if(disk)assert.deepEqual(disk.scores[arm],{...result.score,tape});
    evaluated[arm]=result;
  }
  if(disk){
    assert.equal(disk.id,row.id);
    keys(disk.scores,arms);
    assert.deepEqual(disk.training,run.training);
  }
  return evaluated;
}

// Reverse every bit the agent was not permitted to see. Predictions,
// actions, costs, choices and the verified outcome sequence must be invariant.
function hiddenTwin(row,run,arm){
  const twin={...row};
  for(const [stage,tape] of [['train',run.training],['eval',run.scores[arm].tape]]){
    for(const role of ['a','b']){
      const key=stage+role.toUpperCase();
      twin[key]=[...row[key]].map((x,i)=>tape[i][2]===role||tape[i][3]===role?x:String(1-Number(x))).join('');
    }
  }
  assert.notDeepEqual(twin,row);
  return twin;
}
function challenge(row,run,disk){
  const arms=confirmed;
  let n=0;
  for(const arm of arms){
    const solo={...run,scores:{[arm]:run.scores[arm]}};
    assert.deepEqual(check(hiddenTwin(row,run,arm),solo,[arm]),check(row,solo,[arm]));
  }
  for(const edit of [
    r=>r.training[0][0]=.5, r=>r.scores.partition.tape[0][0]=.5,
    r=>r.scores.partition.tape[13][1]+=.01, r=>r.scores.partition.tape[1][2]='invalid',
    r=>r.scores.partition.tape[2][3]='a', r=>r.scores.partition.tape[3][4]=null,
    r=>r.scores.partition.tape[8][5]++, r=>r.scores.partition.tape.pop(),
    r=>r.scores.partition.goals=36, r=>delete r.scores.priorFree,
  ]){
    const changed=structuredClone(run);
    edit(changed);
    assert.throws(()=>check(row,changed,arms));
    n++;
  }
  for(const key of ['goals','brier','net','reads','total']){
    const changed=structuredClone(disk);
    changed.scores.partition[key]+=1;
    assert.throws(()=>check(row,run,arms,changed));
    n++;
  }
  return {rejected:n,hiddenTwins:arms.length};
}
// Separate, post-hoc intervention. Forfeiting a quote preserves its effect
// on the action distribution, but the planner never sees the peer label.
// Do not add a synthetic control to the frozen nine-arm gate.
function stressReport(design,sim,matched){
  const comparisons={primary:pairs.primary,online:pairs.online,acquisition:pairs.acquisition,
    paidVsMasked:['partition','masked'],maskedVsFree:['masked','free']};
  const arms=['partition','free','frozen','baseline','masked'];
  const {panels,sha256,protocol}=design;
  if(!matched){
    assert.equal(sha256,'692841815bc7c317eebdc6030a7a6f3267f5095e2abf0b2e19c1e05f56f200c6');
    assert.deepEqual(arms,protocol.policies);
    for(const [name,contrast] of Object.entries(comparisons))assert.equal(protocol[name],contrast.join(' minus '));
  }
  assert.equal(sim.sha256,sha256);
  assert.equal(sim.design,'synthetic-simulation');
  assert.equal(sim.batches.length,8);
  const rows=sim.batches.map((batch,i)=>{
    assert.equal(batch.length,8);
    return batch.map((run,j)=>{
      if(!matched)return check(panels[i][j],run,arms);
      const original=matched.sim.batches[i][j];
      assert.deepEqual(run.training,original.training);
      const {masked}=check(panels[i][j],run,['masked']);
      return {...matched.rows[i][j],masked};
    });
  });
  const totals=sequences=>{
    const group=summarize(sequences,arms,comparisons);
    const {acquisition,paidVsMasked,maskedVsFree}=group.contrasts;
    assert.equal(Math.round(acquisition*10),Math.round(paidVsMasked*10)+Math.round(maskedVsFree*10));
    assert.equal(group.totals.masked.reads,0);
    return group;
  };
  const pooled=totals(rows.flat());
  const mechanisms=Object.fromEntries(design.templates.map(({key},i)=>[key,totals(rows.flatMap(b=>b.slice(2*i,2*i+2)))]));
  const sample=sim.batches[0][0],solo={...sample,scores:{masked:sample.scores.masked}};
  const reference=check(panels[0][0],solo,['masked']);
  assert.deepEqual(check(hiddenTwin(panels[0][0],solo,'masked'),solo,['masked']),reference);
  return {sha256,postHoc:true,syntheticOnly:true,automaticPromotion:false,causalEffectIdentified:false,
    independentRows:false,comparisons,batches:rows.map(totals),mechanisms,pooled};
}
function audit(diagnostic,reserve=false){
  const dir=new URL('../benchmarks/proactive/evidence-upgrade/'+(diagnostic?'partition-v1':'partition-confirmation-v1')+'/',import.meta.url);
  const load=name=>JSON.parse(readFileSync(new URL(name+'.json',dir)));
  const design=reserve?reservePanels():diagnostic?jointPanels():partitionPanels();
  const {sha256,panels,protocol}=design;
  assert.equal(sha256,reserve?'8e94b90dde9943b6c8a830f697d7dac988db8b7d48ba1f4cb7bf2cfe6c8619b5':diagnostic?'936660b6f9a650f346011c4da1035a0191e2c62f4dfff3155ebe1cab0b89c28d':
    '3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b');
  const comparisons=reserve?{protection:['reserve','partition'],acquisition:['reserve','free'],
    online:['reserve','frozen'],primary:['reserve','baseline'],transfer:['reserve','prior']}:diagnostic?{passive:pairs.passive,frozenComparison:['free','priorFree']}:pairs;
  const arms=reserve?['reserve','partition','free','frozen','baseline','prior']:diagnostic?blind:confirmed;
  const prefix=reserve?'reserve-':'';
  const sim=load(prefix+'simulation'),disk=diagnostic?null:load(prefix+'disk');
  if(!diagnostic){
    assert.deepEqual([...protocol.policies].sort(),[...arms].sort());
    for(const [name,contrast] of Object.entries(comparisons))assert.equal(protocol[name].split(',')[0],contrast.join(' minus '));
    assert.equal(disk.sha256,sha256);
    assert.equal(disk.panel,1);
    assert.equal(disk.design,'disk-synthetic');
    assert.equal(disk.runs.length,8);
  }
  assert.equal(sim.sha256,sha256);
  assert.equal(sim.design,'synthetic-simulation');
  assert.equal(sim.batches.length,8);
  const rows=sim.batches.map((batch,i)=>{
    assert.equal(batch.length,8);
    return batch.map((r,j)=>check(panels[i][j],r,arms,i===0?disk?.runs[j]:null));
  });
  const totals=rows=>summarize(rows,arms,comparisons);
  const batches=rows.map(totals),pooled=totals(rows.flat());
  const mechanisms=Object.fromEntries(['persistent','reversal','noisy','short'].map((m,i)=>
    [m,totals(rows.flatMap(batch=>batch.slice(2*i,2*i+2)))]));
  const gates=reserve?Object.keys(comparisons):required;
  const gate=diagnostic?null:gates.every(k=>pooled.contrasts[k]>0&&batches[0].contrasts[k]>0);
  const summary={sha256,diagnostic,syntheticOnly:true,independentRows:false,causalEffectIdentified:false,
    automaticPromotion:false,matchedDiskEvaluationTasks:disk?8*36*arms.length:0,gate,comparisons,batches,
    mechanisms,pooled,examples:actionChanges(sim,panels,pooled,comparisons)};
  const tests={};
  if(reserve){
    summary.balance=Object.fromEntries(['balanced','independent'].map(name=>{
      const subset=rows.filter((_,i)=>design.balance[i]===name);
      assert.equal(subset.length,4);
      return [name,totals(subset.flat())];
    }));
    const row=panels[0][0],run=sim.batches[0][0];
    const solo={...run,scores:{reserve:run.scores.reserve}};
    assert.deepEqual(check(hiddenTwin(row,run,'reserve'),solo,['reserve']),check(row,solo,['reserve']));
    const index=sim.batches.flat().findIndex(r=>r.scores.reserve.tape.some((t,i)=>t[3]!==r.scores.partition.tape[i][3]));
    assert.ok(index>=0);
    const mixed=structuredClone(sim.batches.flat()[index]);
    mixed.scores.reserve=mixed.scores.partition;
    assert.throws(()=>check(panels.flat()[index],mixed,arms));
    tests.hiddenTwins=1;
    tests.rejected=1;
  }else if(disk)Object.assign(tests,challenge(panels[0][0],sim.batches[0][0],disk.runs[0]));
  function reconcile(name,report){
    if(process.argv.includes('--write'))writeFileSync(new URL(name+'.json',dir),JSON.stringify(report,null,2)+'\n');
    else assert.deepEqual(load(name),report);
  }
  reconcile(prefix+'summary',summary);
  if(disk&&!reserve){
    const balanced=stressReport(design,load('masked'),{sim,rows});
    const unbalanced=stressReport(independentGroups(),load('independent-tapes'));
    reconcile('stress',{balanced,unbalanced});
    tests.postHoc={balanced:balanced.pooled.contrasts,unbalanced:unbalanced.pooled.contrasts};
  }
  return {diagnostic,gate,matched:summary.matchedDiskEvaluationTasks,evaluated:pooled.tasks*arms.length,
    contrasts:pooled.contrasts,...tests};
}
const controls=checkControls(),forks=checkForks();
console.log(JSON.stringify({status:'PASS',forkMutations:forks.mutations,controlMutations:controls.mutations,diagnostic:audit(true),confirmation:audit(false),reserve:audit(false,true)}));
