// node --import tsx scripts/verify-file-evidence-horizon.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runWindows,FileChangeDomain,compileFileChangeSkill,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory,compareFileTrajectories} from './score-file-trajectory.mjs';
import {auditHorizonSource,scoreHorizonTraining} from './evidence-horizon-source.mjs';
import {compileHorizon,planHorizon,horizonValidity} from '../src/runtime/file-evidence-horizon.ts';
import {priceHorizon} from './evidence-horizon-oracle.mjs';

const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,`${x} differs from ${y}`);
const scopes=['a','b'];
const bits=word=>Array.from(word,x=>x==='1');
const words=['0000','0101','1010','1111','0000','0101','1010','1111'];
const labels=words.flatMap(bits);
const profile=compileHorizon(scopes,{a:Array(32).fill(null),b:labels});
assert.equal(profile.a.supported.flat().includes(true),false);
assert.equal(profile.b.supported[0][2],true);
const initial={scopes,profile,masks:{a:'',b:''},changes:{a:Array(32).fill(true),b:Array(32).fill(true)},tick:0,remaining:3,reads:1};
const smallProfile=word=>compileHorizon(scopes,{a:Array(16).fill(null),b:[...word].map(x=>x==='?'?null:x==='1')});
const sparse={...initial,profile:smallProfile('000?01??10??111?'),changes:{a:Array(16).fill(true),b:Array(16).fill(true)}};
assert.deepEqual(sparse.profile.b.supported[0],[false,true,false,false]);
assert.equal(planHorizon(sparse).selected,'none','one supported lag must not authorize another');
assert.equal(horizonValidity(smallProfile('0000111100001111').b.weights,''),.5);
assert.equal(priceHorizon(sparse).selected,'none');
const p=(mask)=>horizonValidity(profile.b.weights,mask);
close(p('1'),.5);
close(p('1?'),.9);
close(p('0?'),.1);
close(p('1??'),.5);
for(const remaining of [1,2,3,4]){
  const input={...initial,remaining};
  const actual=planHorizon(input),reference=priceHorizon(input);
  assert.equal(actual.selected,reference.selected);
  for(const [key,v] of Object.entries(reference.returns))close(actual.returns[key],v);
  assert.equal(actual.selected,remaining<=2?'none':'inspect:b');
}
const noSupport=compileHorizon(scopes,{a:labels,b:labels.map((v,i)=>i%4===0?null:v)});
assert.ok(noSupport.b.supported[0].every(v=>!v));
const iid=compileHorizon(scopes,{a:Array(32).fill(null),b:['0000','0011','0101','0110','1001','1010','1100','1111'].flatMap(bits)});
assert.equal(planHorizon({...initial,profile:iid,remaining:2}).selected,'none');

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'evidence-horizon-'));
const run=(...args)=>runWindows(dir,...args);
const train=(pattern,opts)=>run('01'.repeat(16),pattern.join(''),opts);
function check(path,source){
  const n=path.exported.events.length;
  const x=scoreFileTrajectory(path.exported,{horizonSource:source,minEss:n,minSamples:n});
  assert.ok(x.identifiable,x.reason);
  assert.equal(x.samples,n);
  assert.equal(x.verifiedGoalCount,path.goals);
  close(x.realizedNet,path.goals*10.5-n*2.2-.4*path.reads);
  close(x.costs.information??0,.4*path.reads);
  assert.equal(x.policyEffect.identifiable,false);
  return x;
}
function pair(a,b,source){
  const paired=compareFileTrajectories(a.exported,b.exported,{horizonSource:source,strictPairing:true,minPairs:a.picks.length});
  assert.ok(paired.identifiable,paired.reason);
  close(paired.delta.realizedNet,10.5*(a.goals-b.goals)-.4*(a.reads-b.reads));
  assert.equal(paired.causalEffect.identifiable,false);
  return paired.delta.realizedNet;
}
async function panel(source,worlds,{draw,legacy=false}={}){
  const totals={};
  const arms={active:{},blind:{information:'none'},...(legacy?{successor:{lookahead:'locked-successor.v1'}}:{})};
  const contexts=[];
  for(const [i,[a,b]] of worlds.entries()){
    let active;
    for(const [name,control] of Object.entries(arms)){
      const trial=await run(a,b,{source,draw:draw&&((id,s)=>draw(i,id,s)),tenant:'world-'+i,...control});
      const x=check(trial,source);
      const row=totals[name]??={verified:0,tasks:0,reads:0,net:0,brier:0,...(name!=='active'?{activeWins:0,ties:0,activeLosses:0}:{})};
      row.verified+=x.verifiedGoalCount;
      row.tasks+=x.samples;
      row.net+=x.realizedNet;
      row.brier+=x.priorBrier*x.samples;
      row.reads+=trial.reads;
      if(!active){
        active=trial;
        contexts.push(trial.exported.events.map(e=>[e.tenantId,e.taskId,e.evidence.raw.task,e.evidence.raw.baseline,
          e.evidence.raw.observation.files,e.receipt.candidates,e.originalReceipt.context.actionRandomization,
          e.receipt.context.actionRandomization,e.receipt.context.informationAllowance.limit,e.receipt.budget]));
      }else{
        const delta=pair(active,trial,source);
        row[delta>1e-8?'activeWins':delta< -1e-8?'activeLosses':'ties']++;
      }
    }
  }
  for(const row of Object.values(totals)){
    row.brier=Number((row.brier/row.tasks).toFixed(6));
    row.net=Number(row.net.toFixed(6));
  }
  return {totals,contexts};
}
const worlds=(flip=false)=>['000','010','101','111'].flatMap(b=>['000','111'].map(a=>[a,flip?b.slice(0,2)+Number(b[0]==='0'):b]));
try{
  const balancedA='0000001111001111'.repeat(2);
  const schedule=(i,id,stage)=>createHash('sha256').update(['paired-horizon.v1',i,id,stage].join('/')).digest().readUIntBE(0,6);
  const allPairs=['000','001','110','111'].flatMap(a=>['000','010','101','111'].map(b=>[a,b]));
  const trainingScore=source=>scoreHorizonTraining(source.skill,source.training);
  const rotate=(a,n)=>[...a.slice(n),...a.slice(0,n)];
  async function study(offset){
    const trainB=rotate(words,offset).join('');
    const draw=(id,s)=>schedule(-1,id,s);
    const collecting=await run(balancedA,trainB,{draw,collect:true,restart:offset===0});
    const ordinary=await run(balancedA,trainB,{draw});
    const tasks=rotate(allPairs,offset*5);
    for(const [i,e] of collecting.training.events.entries()){
      const control=ordinary.training.events[i];
      assert.deepEqual(e.evidence.raw.observation.files,control.evidence.raw.observation.files);
      assert.deepEqual(e.receipt.context.actionRandomization,control.receipt.context.actionRandomization);
      assert.deepEqual(e.receipt.context.resourceBudget,control.receipt.context.resourceBudget);
    }
    assert.equal(scoreFileTrajectory(collecting.training,{phase:'train'}).reason,'requires-horizon-training-audit');
    const forged=structuredClone(collecting.skill.source);
    forged.records[4].priorDecision.context.horizonTraining.deficits.a++;
    assert.throws(()=>compileFileChangeSkill(forged,{id:'forged',createdAt:collecting.skill.createdAt,validUntil:collecting.skill.validUntil}));
    let reference;
    async function pipeline(source){
      const train=trainingScore(source);
      const {totals,contexts}=await panel(source,tasks,{draw:schedule});
      if(reference)assert.deepEqual(contexts,reference);
      else reference=contexts;
      const data=auditHorizonSource(source.skill,source.training);
      const model=compileHorizon(scopes,data.labels);
      const support=Object.fromEntries(scopes.map(s=>[s,{observations:data.labels[s].filter(x=>x!==null).length,
        firstToThird:model[s].counts[0][2],supported:model[s].supported[0][2]}]));
      const total=Number((train.realizedNet+totals.active.net).toFixed(6));
      return {support,train:{goals:train.verifiedGoalCount,net:Number(train.realizedNet.toFixed(6))},...totals,total};
    }
    const paired=await pipeline(collecting),ordinaryResult=await pipeline(ordinary);
    return {offset,paired,ordinary:ordinaryResult,delta:Number((paired.total-ordinaryResult.total).toFixed(6))};
  }
  if(process.argv.includes('--rotations')){
    const rotations=[];
    for(const offset of [1,2,3])rotations.push(await study(offset));
    assert.deepEqual(rotations.map(row=>row.delta),[25.1,63,67.1]);
    assert.deepEqual(rotations.map(row=>row.paired.active.reads),[16,0,16]);
    close(rotations.reduce((n,row)=>n+row.paired.active.net-row.paired.blind.net,0),60.7);
    console.log(JSON.stringify({status:'PASS',design:'synthetic-order-sensitivity',rotations}));
  }else await verifyScenarios();

  async function verifyScenarios(){
    const pipeline=await study(0);
    assert.equal(pipeline.delta,10.5);
    assert.deepEqual(pipeline.paired.support.b.firstToThird,[2,0,0,1]);
    assert.equal(pipeline.paired.active.reads,0);
    const source=await train(words);
    const first=await run('000','101',{source,restart:true});
    check(first,source);
    assert.equal(first.picks,'aab');
    assert.deepEqual(first.queries,['inspect:b','none','none']);
    assert.equal(scoreFileTrajectory(first.exported).reason,'missing-horizon-source');
    assert.equal(scoreFileTrajectory(first.exported,{horizonSource:source,targetAction:'a'}).reason,'precommitted-action');
    const forgedSource=structuredClone(source);
    forgedSource.training.events[1].evidence.raw.observation.files.b=source.training.events[0].evidence.raw.observation.files.b;
    assert.equal(scoreFileTrajectory(first.exported,{horizonSource:forgedSource}).reason,'invalid-horizon-evidence');
    const probes=[
      ([r])=>r.priorDecision.context.horizon.profile.b.weights.fill(.0625),
      ([r])=>r.decision.context.horizon.profile.a.supported[0][2]=true,
      ([,r])=>r.priorDecision.context.horizon.masks.b='0',
      ([r])=>r.information.decision.context.learningRollout.returns.none+=1,
      ([r])=>r.information.decision.context.learningRollout.optionValue=.4,
      ([r])=>r.information.decision.context.learningRollout.policyReturn+=1,
      ([r])=>r.information.decision.context.predictedGain['inspect:b']=3,
      ([r])=>r.information.decision.predictions['inspect:b']=1,
      ([r])=>r.decision.context.skill.sourceCutoff+=1,
      ([r])=>r.priorDecision.context.lockedActionDraw.numerator++,
      ([r])=>delete r.priorDecision.behaviorProbabilities,
      ([,r])=>r.priorDecision.context.informationAllowance.remaining++,
      ([,,r])=>r.priorDecision.predictions.b=.5,
      ([,,r])=>r.decision.predictions.a=.5,
      ([,,r])=>r.decision.context.parameterAt++,
      ([,,r])=>r.information.decision.context.learningRollout.verifiedReturn=true,
    ];
    for(const [i,forge] of probes.entries()){
      const mutation=structuredClone(first.snapshot);
      forge(mutation.records);
      const rebuilt=exportFileTrajectory(mutation);
      assert.equal(scoreFileTrajectory(rebuilt,{horizonSource:source}).identifiable,false,'accepted probe '+i);
    }
    const truncated=structuredClone(first.snapshot);
    truncated.records.pop();
    assert.equal(scoreFileTrajectory(exportFileTrajectory(truncated),{horizonSource:source}).identifiable,false);
    const checkpoint=path.join(first.options.root,'state.json');
    const bad=structuredClone(first.snapshot);
    probes[0](bad.records);
    fs.writeFileSync(checkpoint,JSON.stringify(bad));
    assert.throws(()=>new FileChangeDomain(first.options));
    fs.writeFileSync(checkpoint,JSON.stringify(first.snapshot));
    const restored=new FileChangeDomain(first.options);
    assert.deepEqual(restored.snapshot(),first.snapshot);
    assert.throws(()=>restored.describeInformationPolicy('always'));
    assert.throws(()=>restored.activateInformationPolicy({id:'renamed',information:'value',expectedPreviousId:restored.currentInformationPolicy().id}));
    await assert.rejects(run('00000','00000',{source}),/at most four/);
    await assert.rejects(run('000','000',{source,gap:true}),/cadence/);
    const expiring=compileFileChangeSkill(source.skill.source,{id:'expires',createdAt:source.skill.createdAt,validUntil:1_206_000});
    await assert.rejects(run('000','000',{source:{...source,skill:expiring}}),/exceeds skill validity/);
    for(const extra of [{supersede:true},{}]){
      const trial=await run('000',extra.supersede?'101':'?01',{source,...extra});
      check(trial,source);
      assert.equal(trial.reads,1);
      assert.equal(trial.snapshot.records[2].priorDecision.context.horizon.masks.b[0],'?');
      close(trial.snapshot.records[2].priorDecision.context.conditionalPredictions.b,.5);
    }
    const short=await run('00','10',{source,early:true});
    check(short,source);
    assert.equal(short.reads,0);
    const laterSource=await train(['0000','0010','0101','0111','1000','1010','1101','1111']);
    const delay=await run('0000','0101',{source:laterSource});
    const delayBlind=await run('0000','0101',{source:laterSource,information:'none'});
    check(delay,laterSource);
    check(delayBlind,laterSource);
    const offer=delay.snapshot.records[0].information.decision.context.learningRollout;
    assert.ok(offer.optionValue>0);
    assert.deepEqual(delay.queries,['none','inspect:b','none','none']);
    assert.equal(delay.picks,'aaab');
    close(pair(delay,delayBlind,laterSource),10.1);
    const anti=await train(['0011','0110','1001','1100','0011','0110','1001','1100']);
    const negative=await run('000','001',{source:anti});
    check(negative,anti);
    assert.equal(negative.picks,'aab');
    close(negative.snapshot.records[2].priorDecision.context.conditionalPredictions.b,.9);
    assert.equal(scoreFileTrajectory(negative.exported,{horizonSource:source}).identifiable,false);
    const aligned=await panel(source,worlds(),{legacy:true});
    const reversed=await panel(source,worlds(true));
    const coverage=await run(balancedA,words.join(''),{draw:(id,s)=>s==='action'?(Number(id.split('-')[1])<16?0:2**48-1):schedule(-1,id,s)});
    const balanced=await panel(coverage,allPairs,{draw:schedule,legacy:true});
    assert.equal(aligned.totals.active.verified,14);
    assert.equal(aligned.totals.blind.activeWins,2);
    close(aligned.totals.active.net-aligned.totals.blind.net,17.8);
    close(reversed.totals.active.net-reversed.totals.blind.net,-24.2);
    assert.equal(reversed.totals.blind.activeLosses,8);
    close(balanced.totals.active.net-balanced.totals.blind.net,35.6);
    assert.equal(pipeline.ordinary.active.reads,0);
    assert.equal(pipeline.ordinary.blind.ties,16);
    console.log(JSON.stringify({status:'PASS',design:'synthetic-paired-replay',causalEffectIdentified:false,
      rejectedMutations:probes.length,delay:{queries:delay.queries,optionValue:offer.optionValue},
      aligned:aligned.totals,reversed:reversed.totals,balanced:balanced.totals,pipeline}));
  }
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}
