// B162 supplement. Read one behavior arm at a time. The target replay
// receives only the observed prefix, never an action from a different run.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {importanceWeights} from '../src/core/off-policy-evaluation.ts';
import {InspectionTrial} from '../src/runtime/file-inspection-agreement.ts';

const root=new URL('../',import.meta.url);
const base='benchmarks/proactive/evidence-upgrade/';
const dir=base+'phase3-batch162/';
const path=new URL(base+'inspection-agreement-support.json',root);
const hash=b=>createHash('sha256').update(b).digest('hex');
const binding=readFileSync(new URL(dir+'binding.json',root));
assert.equal(hash(binding),'d13786d0ff3dbf24fc7a9b60a8d5df304bcf20e06288b5a1df66cf76a53bc058');
const index=JSON.parse(binding);
function load(name){
  const bytes=readFileSync(new URL(dir+name,root));
  assert.equal(hash(bytes),index[dir+name]);
  return JSON.parse(name.endsWith('.gz')?gunzipSync(bytes):bytes);
}
const prior=load('prior.json'),spec=load('protocol.json');
const inputHash=index[dir+'inputs.json'];
const signature=a=>a.join('.');
const pick=p=>p.joint.candidates[p.joint.chosen].actions;
function probabilities(plan){
  const {candidates,probabilities,chosen}=plan.joint;
  assert.deepEqual(probabilities,candidates.map((_,i)=>Number(i===chosen)));
  assert.equal(new Set(candidates.map(c=>signature(c.actions))).size,candidates.length);
  return new Map(candidates.map((c,i)=>[signature(c.actions),probabilities[i]]));
}

function audit(panel,behavior,target){
  const t=load('traces/'+panel+'-'+behavior+'.json.gz');
  const n=t.cfg.streams.length;
  assert.equal(t.cfg.mode,behavior);
  assert.equal(t.inputs,inputHash);
  assert.equal(t.panel,panel);
  assert.equal(t.protocol,index[dir+'protocol.json']);
  assert.equal(t.days.length,96);
  const tape=spec.tapes[panel];
  const source=new InspectionTrial(prior,behavior,n);
  const policy=new InspectionTrial(prior,target,n);
  const states=[],actions=[],rewards=[],context=[];
  // Candidate numbers have only local meaning: the same action can have
  // different indices after beliefs change. Join on ordered action vectors.
  for(const [i,day] of t.days.entries()){
    const batch=JSON.parse(day.admission);
    const mu=batch.plan;
    assert.deepEqual(source.plan(mu.orders,tape[i]),mu);
    const pi=policy.plan(mu.orders,tape[i]);
    if(i<48){
      assert.deepEqual(pi.quotes,mu.quotes);
      assert.equal(pi.selected,mu.selected);
      assert.deepEqual(pi.readProbabilities,mu.readProbabilities);
    }else{
      const keys=mu.joint.candidates.map(c=>signature(c.actions));
      const behaviorLaw=probabilities(mu),targetLaw=probabilities(pi);
      const id=context.length;
      const action=keys.indexOf(signature(pick(mu)));
      const proposed=keys.indexOf(signature(pick(pi)));
      assert.equal(keys.length,(n+1)*2**n);
      assert.ok(action>=0&&proposed>=0&&keys.every(k=>targetLaw.has(k)));
      context.push({key:batch.key,mu:keys.map(k=>behaviorLaw.get(k)),pi:keys.map(k=>targetLaw.get(k))});
      const policyAt=field=>({numActions:keys.length,prob:(s,a)=>context[s][field][a]});
      if(context[id].mu[proposed]===0){
        // No target answer, target reward or next observation is used. Supply
        // the actual logged reward only to exercise the existing support test.
        const prefix={states:[...states,id,id+1],actions:[...actions,action],
          rewards:[...rewards,credit(day,mu.selected,n)]};
        assert.throws(()=>importanceWeights([prefix],policyAt('pi'),policyAt('mu')),
          new RegExp('target support is not covered by behavior at state '+id+', action '+proposed+'$'));
        if(id){
          const [common]=importanceWeights([{states:[...states,id],actions,rewards}],policyAt('pi'),policyAt('mu'));
          assert.equal(common.trajectory,1);
          assert.ok(common.stepRatios.every(x=>x===1));
        }
        const remainder=96-i;
        const low=-(22*n+4)*remainder,high=83*n*remainder;
        return {panel,index:i,context:batch.key,matchedSteps:id,observed:pick(mu),target:pick(pi),
          targetMass:context[id].pi[proposed],behaviorMass:context[id].mu[proposed],
          remainingReturnBounds:[low/10,high/10],trajectoryWeight:0};
      }
      states.push(id);
      actions.push(action);
      rewards.push(credit(day,mu.selected,n));
    }
    const facts=day.windows.map(x=>x.fact);
    assert.deepEqual(source.settle(facts),day.state);
    policy.settle(facts);
  }
  return {panel,matchedSteps:48,trajectoryWeight:1};
}

function credit(day,selected,n){
  const reward=105*day.windows.filter(w=>w.fact.hit).length-22*n-4*Number(selected!==null);
  assert.ok(reward>=-22*n-4&&reward<=83*n);
  return reward/10;
}

function report(behavior,target){
  const panels=[0,1,2,3].map(k=>audit(k,behavior,target));
  assert.ok(panels.every(x=>x.trajectoryWeight===0&&x.behaviorMass===0&&x.targetMass===1));
  // The realized path likelihood ratios all vanish. The density ratio
  // on unobserved trajectories and its global maximum do not exist.
  return {behavior,target,panels,verdict:'unidentified',reason:'missing support',
    usableTrajectories:0,ess:null,maximumWeight:null,estimate:null,interval:null};
}
for(const bad of [null,[],[.5,.5],[1,null],[1,undefined]]){
  assert.throws(()=>probabilities({joint:{candidates:[{actions:[0]},{actions:[1]}],chosen:0,probabilities:bad}}));
}
const result={binding:hash(binding),reports:[report('agree','shadow'),report('shadow','agree')]};
if(process.argv.length===3&&process.argv[2]==='--record'){
  writeFileSync(path,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
}else{
  assert.equal(process.argv.length,2);
  assert.deepEqual(result,JSON.parse(readFileSync(path)));
}
for(const r of result.reports)console.log(r.behavior,'to',r.target,r.verdict,r.panels.map(p=>p.index));
