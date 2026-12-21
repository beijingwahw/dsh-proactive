import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const [root,scoreFile,output]=process.argv.slice(2);
const protocolBytes=fs.readFileSync(path.join(root,'protocol.json')),p=JSON.parse(protocolBytes);
const score=JSON.parse(fs.readFileSync(scoreFile));
assert.equal(score.protocol,createHash('sha256').update(protocolBytes).digest('hex'));
assert.equal(score.version,'file-regime-switch-score.v1');assert.equal(score.runs.length,64);
const arm=r=>[r.estimator,r.mode,r.queryControl].join('/');
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,JSON.stringify([a,b]));
const find=(key,condition)=>{const matches=score.runs.filter(r=>arm(r)===key
  &&Object.entries(condition).every(([k,v])=>r[k]===v));assert.equal(matches.length,1);return matches[0];};
const world=p.config.finiteEvidence.world,context=Object.keys(world.models[0].contexts)[0];
// In this two-scope experiment either observed action outcome reveals the
// positive scope. These equalities justify comparing purchased and absent Q
// without assuming outcomes of arbitrary unexecuted tools.
for(const model of world.models)for(const row of model.contexts[context]){
  assert.notEqual(row.query[0],row.query[1]);assert.notEqual(row.goal[0],row.goal[1]);
}
function mutualInformation(weights,outcome){
  const joint=new Map(),rows=new Map(),columns=new Map();
  const add=(map,k,x)=>map.set(k,(map.get(k)??0)+x);
  world.models.forEach((model,i)=>{
    const regime=world.transition.families[i];
    for(const r of model.contexts[context]){
      const k=outcome(r),w=weights[i]*r.probability;
      add(rows,regime,w);add(columns,k,w);add(joint,regime+'/'+k,w);
    }
  });
  close(sum([...joint.values()]),1);
  let value=0;
  for(const [key,w]of joint)if(w){
    const [f,k]=key.split('/');value+=w*Math.log(w/(rows.get(f)*columns.get(k)));
  }
  assert.ok(value>=-1e-12);
  return Math.max(0,value);
}
const arms=Object.keys(score.summary),byArm={},effects=[],crossings=[];
for(const key of arms){
  const runs=score.runs.filter(r=>arm(r)===key);
  const evaluation=runs.flatMap(r=>r.evaluation);
  byArm[key]={goals:sum(runs.map(r=>r.eval.goals)),tasks:evaluation.length,queries:sum(runs.map(r=>r.eval.queries)),
    goalBrier:sum(evaluation.map(r=>r.brier))/evaluation.length,regimeBrier:sum(runs.map(r=>r.tracking.regimeBrier))/runs.length,
    evalNet:sum(runs.map(r=>r.eval.net)),lifetimeNet:sum(runs.map(r=>r.lifetimeNet))};
  for(const history of ['persistent','alternating'])for(const mirror of [0,1]){
    const changed=find(key,{history,mirror,future:'changed'}),stable=find(key,{history,mirror,future:'steady'});
    const {cut,eligible,threshold}=changed.tracking;
    assert.equal(eligible,stable.tracking.eligible);
    for(let j=0;j<=cut;j++){
      for(const field of ['weights','regimeBelief','query','chosen','prediction','probability'])
        assert.deepEqual(changed.evaluation[j][field],stable.evaluation[j][field],field);
      if(j<cut)assert.equal(changed.evaluation[j].goal,stable.evaluation[j].goal);
    }
    assert.notEqual(changed.evaluation[cut].goal,stable.evaluation[cut].goal);
    const next=history==='persistent'?'f1':'f0';
    const at=changed.evaluation.findIndex((r,j)=>j>cut&&r.regimeBelief[next]>=threshold&&stable.evaluation[j].regimeBelief[next]<threshold);
    crossings.push({arm:key,history,mirror,eligible,detected:changed.tracking.firstOppositeOffset,
      stableFalseAlarm:stable.tracking.firstOppositeOffset,pairedDivergence:eligible&&at>=0?at-cut:null});
  }
}
const primary='joint/full/value';
for(const future of ['steady','changed'])for(const baseline of ['joint/full/none','reference/full/value','last-pair/full/value','joint/static/value']){
  const rows=score.runs.filter(r=>r.future===future&&arm(r)===primary);
  let goals=0,queries=0,process=0,net=0,lifetime=0;
  for(const r of rows){
    const b=find(baseline,{history:r.history,mirror:r.mirror,future});
    if(baseline==='joint/full/none'){
      assert.equal(r.train.goals,b.train.goals);assert.equal(r.train.queries,b.train.queries);
      assert.deepEqual(r.evaluation[0].weights,b.evaluation[0].weights);
    }
    goals+=r.eval.goals-b.eval.goals;queries+=r.eval.queries-b.eval.queries;
    process+=r.eval.process.cost-b.eval.process.cost;net+=r.eval.net-b.eval.net;lifetime+=r.lifetimeNet-b.lifetimeNet;
  }
  close(net,10.5*goals-.4*queries-process);
  effects.push({future,baseline,goals,queries,process,net,lifetime});
}
const selected=score.runs.filter(r=>arm(r)===primary).flatMap(r=>r.evaluation);
const paid=selected.filter(r=>r.query!==null);
const qOnly=r=>mutualInformation(r.weights,x=>String(+x.query[0]));
const yOnly=r=>mutualInformation(r.weights,x=>String(+x.goal[0]));
const together=r=>mutualInformation(r.weights,x=>String(+x.query[0])+String(+x.goal[0]));
const maxQ=Math.max(...selected.map(qOnly)),maxY=Math.max(...selected.map(yOnly));
close(maxQ,0);close(maxY,0);
const information={unit:'nat',scope:'conditional on the registered finite world and original pre-query weights',
  highestQueryAlone:maxQ,highestOutcomeAlone:maxY,meanPairInformationWhenPurchased:paid.length?sum(paid.map(together))/paid.length:null,
  highestPairInformation:Math.max(...selected.map(together)),paidPairs:paid.length};
// Check common support while both policies still have the same observed
// history. Later, the target may have information the behavior never bought.
const unsupported=[];
const facts=e=>({at:e.at,context:e.context,query:e.query,goal:e.goal,phase:e.phase});
for(const target of score.runs.filter(r=>arm(r)===primary)){
  const behavior=find('joint/full/none',{history:target.history,future:target.future,mirror:target.mirror});
  const readState=id=>JSON.parse(fs.readFileSync(path.join(root,id,'state.json')));
  const observed=readState(behavior.id),alternative=readState(target.id);
  for(let i=8;i<16;i++){
    assert.deepEqual(observed.finiteEvidence.model.events.slice(0,i).map(facts),alternative.finiteEvidence.model.events.slice(0,i).map(facts));
    const b=observed.records[2*i],t=alternative.records[2*i],mu=b.information.decision,pi=t.information.decision;
    assert.deepEqual(b.task,t.task);assert.deepEqual(mu.candidates,pi.candidates);
    assert.deepEqual(mu.context.informationAllowance,pi.context.informationAllowance);
    assert.deepEqual(mu.context.finiteEvidence.modelCursor.weights,pi.context.finiteEvidence.modelCursor.weights);
    const action=pi.candidates.find(a=>pi.behaviorProbabilities[a]>0&&mu.behaviorProbabilities[a]===0);
    if(action!==undefined){
      unsupported.push({target:target.id,behavior:behavior.id,recordIndex:2*i,task:b.task.id,context:b.task.evidencePlan.context,
        behaviorReceipt:mu.id,targetReceipt:pi.id,action,mu:mu.behaviorProbabilities,pi:pi.behaviorProbabilities});
      break;
    }
  }
}
const ope={estimand:'full paid-observation policy from evaluation-no-query trajectories',unsupported,
  status:unsupported.length?'not-identifiable':'not-estimated',importanceWeight:null,effectiveSampleSize:null,
  populationReturnBound:null,advantage:null};
const report={protocol:score.protocol,byArm,effects,crossings,information,ope,
  endpoint:'Offsets count completed changed pairs before the next frozen query decision. Null is censored or ineligible.',
  additionalAnalysis:['paired divergence against matched stable history','model-conditional mutual information in nats','fee decomposition','support at first common-history acquisition disagreement'],
  inferentialUnit:'two specified change directions with matched signals and complements',populationConfidence:null};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({byArm,information}));
