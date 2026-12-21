// node --import tsx scripts/verify-file-evidence-renewal.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {runWindows,FileChangeDomain,exportFileTrajectory} from './file-evidence-fixture.mjs';
import {scoreFileTrajectory,compareFileTrajectories} from './score-file-trajectory.mjs';
import {priceRenewal,renewalForecast} from './evidence-renewal-oracle.mjs';
import {renewBelief,renewOpen,renewDuration,durationBelief,compileHorizon,planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {auditHorizonSource,scoreHorizonTraining} from './evidence-horizon-source.mjs';

const scopes=['a','b'];
const labels=[...'0000010110101111'.repeat(2)].map(x=>x==='1');
const profile=compileHorizon(scopes,{a:Array(32).fill(null),b:labels});
const changes={a:Array(32).fill(true),b:Array(32).fill(true)};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);
const renewal={episode:1,episodes:3,mode:'adaptive',belief:{a:.86,b:.5}};
const base={scopes,profile,changes,tick:0,remaining:3,reads:1,masks:{a:'',b:''},renewal};
const terminal={...base,tick:2,remaining:1,reads:0,masks:{a:'01',b:'1?'}};
// Tied immediate returns. Only B can distinguish source and reversal.
const trial=planHorizon(terminal);
assert.equal(trial.experiment?.preferred,'b');
assert.equal(trial.experiment.greedy,'a');
assert.ok(trial.experiment.values.b>trial.experiment.values.a);
assert.equal(planHorizon({...terminal,renewal:{...renewal,episodes:2}}).experiment,undefined);
assert.equal(planHorizon({...base,renewal:{...renewal,mode:'myopic'}}).selected,'none');
assert.equal(planHorizon(base).selected,'inspect:b');

// With a perfect discriminator, two agreeing observations weight the
// hazards by their stay probabilities. A switch weights them by hazard.
const initial={mass:[1/3,1/3,1/3],same:[.9,.9,.9]};
const one=renewDuration(initial,1,0,true);
assert.deepEqual(one.same,[.99,.95,.75]);
const persistent=renewDuration(one,1,0,true);
const switching=renewDuration(one,1,0,false);
close(persistent.mass[0],.99/2.69);
close(switching.mass[2],.25/.31);
close(durationBelief(switching),(.01**2+.05**2+.25**2)/.31);
const missing=renewDuration(switching,.9,.1,null);
assert.deepEqual(missing.mass,switching.mass);
assert.deepEqual(renewDuration(switching,.2,.2,false),missing);
close(missing.same[2],.375);
// Identical marginal forecasts, unequal value of a test. Only the
// conditional transition distribution changes between the two runs.
const quoteAt=(mass,input=terminal)=>{
  const state={mass,same:[.5,.5,.5]};
  const duration={a:state,b:state};
  const model={...input,renewal:{...renewal,mode:'duration',belief:{a:.5,b:.5},duration}};
  const actual=planHorizon(model),oracle=priceRenewal(model);
  assert.equal(actual.selected,oracle.selected);
  for(const [k,v] of Object.entries(oracle.returns))close(actual.returns[k],v);
  return actual;
};
const advantage=x=>x.experiment.values.b-x.experiment.values.a;
assert.ok(advantage(quoteAt([1,0,0]))>advantage(quoteAt([0,0,1]))+.1);
assert.equal(quoteAt([1,0,0],base).selected,'inspect:b');
assert.equal(quoteAt([0,0,1],base).selected,'none');
assert.throws(()=>quoteAt([1,0,1]),/invalid renewal/);

// Enumerate all latent paths instead of calling the online update as an
// oracle. Two unobserved groups age the evidence without generating labels.
function pathMass(sequence,h){
  const totals=[0,0];
  function visit(k,same,weight){
    if(k===sequence.length){totals[Number(same)]+=weight;return;}
    const hit=sequence[k]==='?' ? 1 : (sequence[k]==='1')===same ? .9 : .1;
    visit(k+1,same,weight*hit*(1-h));
    visit(k+1,!same,weight*hit*h);
  }
  visit(0,true,.9);
  visit(0,false,.1);
  return {evidence:totals[0]+totals[1],same:totals[1]/(totals[0]+totals[1])};
}
function learnAndQuote(sequence){
  const d=Array.from(sequence).reduce((state,y)=>renewDuration(state,.9,.1,y==='?'?null:y==='1'),initial);
  const paths=[.01,.05,.25].map(h=>pathMass(sequence,h));
  const likelihood=paths.reduce((n,x)=>n+x.evidence,0);
  paths.forEach((x,i)=>{
    close(d.mass[i],x.evidence/likelihood);
    close(d.same[i],x.same);
  });
  const input={...base,renewal:{episode:sequence.length,episodes:18,mode:'duration',
    duration:{a:initial,b:d},belief:{a:.9,b:durationBelief(d)}}};
  const actual=planHorizon(input),check=priceRenewal(input);
  const gain=x=>x.returns['inspect:b']-x.returns.none;
  close(gain(actual),gain(check));
  assert.equal(actual.selected,check.selected);
  return {fast:d.mass[2],gain:gain(actual),selected:actual.selected};
}
const slow=learnAndQuote('111111111111??'),fast=learnAndQuote('101010101010??');
assert.ok(slow.fast<.04&&fast.fast>.85);
assert.equal(slow.selected,'inspect:b');
assert.equal(fast.selected,'none');
assert.ok(slow.gain>1&&fast.gain<-.05);

// A weak association can buy a useful check. If the lag is irrelevant
// with high probability, the identical check costs more than it can earn.
const irrelevant={...base,renewal:{...renewal,mode:'open',belief:{a:.1,b:.1},unrelated:{a:.8,b:.8}}};
assert.equal(planHorizon(irrelevant).selected,'none');
assert.equal(renewBelief(.9,.9,.1,false),.5);
assert.equal(renewBelief(.9,.9,.1,null),.86);
const lost=renewOpen(.75,.15,.9,.1,.5,false);
close(lost[0],.025+.925*(.075/.24));
close(lost[1],.025+.925*(.075/.24));
for(const input of [terminal,base,irrelevant,{...base,changes:{a:changes.a.slice(0,27),b:changes.b.map((_,i)=>i%3===1)}}]){
  const actual=planHorizon(input),other=priceRenewal(input);
  assert.equal(actual.selected,other.selected);
  close(actual.never,other.never);
  for(const [action,value] of Object.entries(other.returns))close(actual.returns[action],value);
}
assert.equal(renewalForecast(terminal).validity.b,.5);
const version='evidence-renewal.v1';
let dir;
const run=(...args)=>runWindows(dir,...args);
const key=(...args)=>createHash('sha256').update(args.join('/')).digest().readUIntBE(0,6);
const openVersion='evidence-renewal-open.v1';
const durationVersion='evidence-renewal-duration.v1';
const models={adaptive:version,open:openVersion,duration:durationVersion,myopic:'evidence-renewal-myopic.v1',frozen:'evidence-renewal-frozen.v1',blind:version};
const round=x=>Number(x.toFixed(6));

function score(trial,source){
  const n=trial.picks.length;
  const x=scoreFileTrajectory(trial.exported,{horizonSource:source,minEss:n,minSamples:n});
  assert.ok(x.identifiable,x.reason);
  assert.equal(x.verifiedGoalCount,trial.goals);
  assert.equal(x.samples,n);
  close(x.realizedNet,10.5*trial.goals-2.2*n-.4*trial.reads);
  assert.equal(x.policyEffect.identifiable,false);
  close(x.costs.reasoning,.2*n);
  close(x.costs.waiting,.1*n);
  close(x.costs.verification,.4*n);
  close(x.costs.action,n);
  close(x.costs.failure,.5*(n-trial.goals));
  close(x.costs.information,.4*trial.reads);
  const experiments=trial.snapshot.records.filter(r=>{
    const e=r.priorDecision.context.horizon?.experiment;
    return e&&e.preferred!==e.greedy;
  });
  return {goals:trial.goals,tasks:n,net:round(x.realizedNet),reads:trial.reads,brier:round(x.priorBrier),experiments:experiments.length};
}

async function compare(source,a,b,draw){
  const episodes=b.length/3;
  const results={};
  let active,open,duration;
  const controls=['full','reset','shuffled','static','frozen'];
  const study=Object.keys(models);
  if(process.argv.includes('--controls'))study.push(...controls.map(m=>'coupled-'+m));
  for(const mode of study){
    const coupled=mode.startsWith('coupled-');
    const trial=await run(a,b,{source,episodes,tenant:invert?'replica-2':'replica-1',lookahead:coupled?'locked-successor.v1':models[mode],
      mode:coupled?mode.slice('coupled-'.length):'full',information:coupled||mode==='blind'?'none':'value',draw});
    results[mode]=score(trial,source);
    if(mode==='open')open=trial;
    if(mode==='duration')duration=trial;
    if(!active)active=trial;
    else{
      const pair=compareFileTrajectories(active.exported,trial.exported,{horizonSource:source,strictPairing:true,minPairs:b.length});
      assert.ok(pair.identifiable,pair.reason);
      close(pair.delta.realizedNet,results.adaptive.net-results[mode].net);
      assert.equal(pair.causalEffect.identifiable,false);
    }
  }
  return {results,active,open,duration};
}

async function faults(source){
  const opts={source,lookahead:version,episodes:3};
  const live=await run('000111000','100100101',{...opts,restart:true,checkpoints:[2,3]});
  const {snapshot,exported,options}=live;
  score(live,source);
  const state=i=>snapshot.records[i].priorDecision.context.horizon;
  close(state(3).renewal.belief.b,.5);
  assert.equal(state(5).experiment.preferred,'b');
  assert.equal(state(5).experiment.greedy,'a');
  assert.equal(snapshot.records[5].decision.chosenModel,'b');
  close(state(6).renewal.belief.b,.14);
  assert.equal(state(8).experiment,undefined);
  assert.equal(state(2).renewal.reads,0);
  assert.equal(state(3).renewal.reads,1);
  assert.equal(snapshot.records[3].priorDecision.context.informationAllowance.spent,1);
  assert.equal(scoreFileTrajectory(exported).reason,'missing-horizon-source');
  assert.equal(scoreFileTrajectory(exported,{horizonSource:source,targetAction:'a'}).reason,'precommitted-action');
  const edits=[
    r=>r[2].priorDecision.context.horizon.renewal.alternate.b=.9,
    r=>r[3].decision.context.horizon.renewal.belief.b=.9,
    r=>r[5].priorDecision.context.horizon.experiment.preferred='a',
    r=>r[5].decision.context.horizon.experiment.values.a+=1,
    r=>r[5].priorDecision.context.lockedActionDraw.numerator++,
    r=>r[3].decision.context.informationAllowance.spent=0,
    r=>r[3].priorDecision.context.horizon.renewal.reads=0,
    r=>r[3].information.decision.context.learningRollout.horizon=3,
    r=>r[3].information.decision.context.learningRollout.returns.none+=.4,
    r=>r[2].priorDecision.context.horizon.masks.b='??',
    r=>delete r[4].decision.behaviorProbabilities,
    r=>r[4].decision.context.horizon.renewal.mode='frozen',
    r=>r[4].priorDecision.context.horizon.renewal.source.b=.2,
    r=>r[6].priorDecision.predictions.a=0,
    r=>r.pop(),
  ];
  for(const [index,edit] of edits.entries()){
    const bad=structuredClone(snapshot);
    edit(bad.records);
    const score=scoreFileTrajectory(exportFileTrajectory(bad),{horizonSource:source});
    assert.equal(score.identifiable,false,'accepted mutation '+index);
  }
  const stateFile=path.join(options.root,'state.json');
  const fake=structuredClone(snapshot);
  edits[1](fake.records);
  fs.writeFileSync(stateFile,JSON.stringify(fake));
  assert.throws(()=>new FileChangeDomain(options));
  fs.writeFileSync(stateFile,JSON.stringify(snapshot));
  const recovered=new FileChangeDomain(options);
  assert.deepEqual(recovered.snapshot(),snapshot);
  assert.equal(recovered.informationAllowance().spent,live.reads);
  await assert.rejects(run('000','101',opts),/complete episodes/);
  await assert.rejects(run('000','101',{...opts,episodes:43}),/three-window episodes/);
  await assert.rejects(run('000','101',{...opts,episodes:1,gap:true}),/cadence/);
  for(const supersede of [false,true]){
    const incomplete=await run('000111',supersede?'100101':'10?101',{...opts,episodes:2,supersede});
    score(incomplete,source);
    const h=i=>incomplete.snapshot.records[i].priorDecision.context.horizon;
    if(supersede)assert.equal(h(2).masks.b,'??');
    close(h(3).renewal.belief.b,.86);
  }
  const third=await run('111000111','100100101',{...opts,lookahead:openVersion,restart:true,checkpoints:[3]});
  score(third,source);
  const openEdits=[
    r=>r[2].priorDecision.context.horizon.renewal.neutral.b=.8,
    r=>r[3].decision.context.horizon.renewal.unrelated.b=.15,
    r=>delete r[4].priorDecision.context.horizon.renewal.unrelated,
    r=>r[5].decision.context.horizon.renewal.belief.b=1,
  ];
  for(const edit of openEdits){
    const bad=structuredClone(third.snapshot);
    edit(bad.records);
    assert.equal(scoreFileTrajectory(exportFileTrajectory(bad),{horizonSource:source}).identifiable,false);
  }
  const learned=await run('000111000','100100101',{...opts,lookahead:durationVersion,restart:true,checkpoints:[3,6]});
  score(learned,source);
  const rate=idx=>learned.snapshot.records[idx].priorDecision.context.horizon.renewal.duration.b;
  assert.deepEqual(rate(0),initial);
  assert.deepEqual(rate(3).same,[.5,.5,.5]);
  assert.ok(rate(6).same[0]<rate(6).same[2]);
  const durationEdits=[
    r=>r[3].priorDecision.context.horizon.renewal.duration.b.mass=[.25,.5,.25],
    r=>r[6].decision.context.horizon.renewal.duration.b.same.reverse(),
    r=>delete r[2].priorDecision.context.horizon.renewal.duration,
  ];
  for(const edit of durationEdits){
    const bad=structuredClone(learned.snapshot);
    edit(bad.records);
    assert.equal(scoreFileTrajectory(exportFileTrajectory(bad),{horizonSource:source}).identifiable,false);
  }
  const starved=await run('000111000','100100101',{...opts,lookahead:models.myopic});
  score(starved,source);
  assert.equal(starved.reads,1);
  assert.equal(live.reads,3);
  const unobserved=await run('000111000','100000001',{...opts,lookahead:models.myopic});
  score(unobserved,source);
  assert.deepEqual(starved.queries,unobserved.queries);
  assert.deepEqual(starved.snapshot.records.map(r=>r.priorDecision.context.horizon),
    unobserved.snapshot.records.map(r=>r.priorDecision.context.horizon));
  return {mutations:edits.length+openEdits.length+durationEdits.length,reads:live.reads,belief:[0,3,6].map(i=>state(i).renewal.belief.b),
    experiment:state(5).experiment};
}

// Diagnostic only. Force coverage on 12 terminal actions, then suppress
// the next two B outcomes. The last two groups use ordinary interior draws.
async function durationStress(source){
  const results={};
  for(const pattern of ['steady','alternating']){
    const b=(pattern==='steady'?'101101':'101100').repeat(6)+'101100101100';
    const draw=id=>{
      const i=Number(id.slice(5));
      return i>=42 ? 2**47 : i<36&&i%3===2 ? 2**48-1 : 0;
    };
    const rows=[];
    for(const invert of [false,true]){
      const a=(invert?'111000':'000111').repeat(8);
      const opts={source,draw,episodes:16,tenant:'stress-'+pattern+'-'+Number(invert)};
      const runArm=async mode=>{
        const trial=await run(a,b,{...opts,lookahead:models[mode]});
        const records=trial.snapshot.records;
        for(const [i,r] of records.entries()){
          assert.equal(r.decision.context.actionRandomization.numerator,draw('eval-'+i));
          if(i<42)assert.equal(r.decision.chosenModel,i<36&&i%3===2?'b':'a');
        }
        return {trial,metrics:score(trial,source),tail:trial.queries.slice(42),
          finalActions:trial.picks.slice(42),renewal:records[42].priorDecision.context.horizon.renewal};
      };
      const fixed=await runArm('adaptive'),learned=await runArm('duration');
      const pair=compareFileTrajectories(learned.trial.exported,fixed.trial.exported,
        {horizonSource:source,strictPairing:true,minPairs:48});
      assert.ok(pair.identifiable,pair.reason);
      const fastWeight=learned.renewal.duration.b.mass[2];
      close(fastWeight,pattern==='steady'?slow.fast:fast.fast);
      assert.equal(fixed.tail[0],'inspect:b');
      assert.equal(learned.tail[0],pattern==='steady'?'inspect:b':'none');
      assert.equal(learned.finalActions,fixed.finalActions);
      assert.equal(learned.metrics.goals,fixed.metrics.goals);
      assert.equal(fixed.metrics.reads-learned.metrics.reads,pattern==='steady'?0:2);
      close(pair.delta.realizedNet,pattern==='steady'?0:.8);
      assert.equal(pair.causalEffect.identifiable,false);
      const row=x=>({...x.metrics,finalQueries:x.tail,finalActions:x.finalActions});
      rows.push({invert,fastWeight:round(fastWeight),fixed:row(fixed),learned:row(learned),delta:round(pair.delta.realizedNet)});
    }
    results[pattern]=rows;
  }
  return {design:'synthetic-forced-coverage',causalEffectIdentified:false,results};
}

const scenario=process.argv.find(s=>s.startsWith('--case='))?.slice(7)??'faults';
const cases={
  noise:['000','101','001','100','011','110','010','111','010','011','111','110'],
  challenge:['100','110','001','011','100','110','001','011','101','010','111','000'],
  legacy:['101','010','111','000','100','001','110','011','101','010','111','000'],
  stable:['101','111','000','010','101','111','000','010','101','010','111','000'],
};
const invert=process.argv.includes('--complement');
const training=process.argv.find(s=>s.startsWith('--training='))?.slice(11)??'fixture';
assert.ok(['fixture','ordinary','paired'].includes(training));
assert.ok(scenario==='faults'||Object.hasOwn(cases,scenario));
const tape=(id,stage)=>key('paired-horizon.v1',-1,id,stage);
dir=fs.mkdtempSync(path.join(os.tmpdir(),'file-renewal-'));
try{
  const source=training==='fixture'?await run('01'.repeat(16),labels.map(Number).join('')):
    await run('0000001111001111'.repeat(2),'0101101011110000'.repeat(2),{draw:tape,collect:training==='paired'});
  if(process.argv.includes('--duration-stress')){
    assert.equal(training,'fixture');
    console.log(JSON.stringify(await durationStress(source)));
  }else if(scenario==='faults'){
    console.log(JSON.stringify({status:'PASS',duration:{slow,fast},faults:await faults(source)}));
  }else{
    const runA=(invert?'111000':'000111').repeat(6);
    const runB=cases[scenario].join('');
    const {results,active,open,duration}=await compare(source,runA,runB,training==='fixture'?undefined:tape);
    for(const [i,e] of active.exported.events.entries()){
      for(const [j,s] of scopes.entries()){
        const bytes=Buffer.from(e.evidence.raw.observation.files[s],'base64');
        const valid=(j?runB:runA)[i]==='1';
        assert.deepEqual(JSON.parse(bytes),{schema:'config.v1',revision:i+1,unit:'ms',value:valid?42:-1});
      }
      if(training!=='fixture')assert.equal(e.receipt.context.actionRandomization.numerator,tape(e.taskId,'action'));
    }
    const trace=active.snapshot.records.filter((_,i)=>i%3===2).map(r=>{
      const h=r.priorDecision.context.horizon;
      return [h.renewal.belief.b,h.masks.b,r.decision.chosenModel,r.verdict.goalAchieved];
    });
    const audit=auditHorizonSource(source.skill,source.training);
    const support=compileHorizon(scopes,audit.labels);
    const cost=scoreHorizonTraining(source.skill,source.training);
    if(scenario==='challenge'&&training==='fixture'){
      assert.equal(results.adaptive.experiments,1);
      assert.equal(results.adaptive.goals,19);
      assert.equal(results.myopic.reads,1);
      assert.ok(trace[2][0]<.2&&trace.at(-1)[0]>.8);
    }
    if(scenario==='challenge'&&training==='ordinary'){
      assert.equal(results.adaptive.reads,0);
      assert.deepEqual(results.adaptive,results.blind);
    }
    if(scenario==='stable'&&training==='fixture')assert.equal(results.adaptive.net,results.frozen.net);
    if(scenario==='noise'&&training==='fixture')assert.ok(results.open.reads<results.adaptive.reads);
    console.log(JSON.stringify({scenario,invert,training,trainingGoals:cost.verifiedGoalCount,trainingNet:round(cost.realizedNet),
      pairs:scopes.map(s=>support[s].counts[0][2]),results,trace,
      duration:duration.snapshot.records.filter((_,i)=>i%3===0).map(r=>{
        const z=r.priorDecision.context.horizon.renewal;
        return [...z.duration.b.mass.map(round),round(z.belief.b),r.information.decision.chosenModel];
      }),
      ...(open?{unrelated:open.snapshot.records.filter((_,i)=>i%3===0).map(r=>round(r.priorDecision.context.horizon.renewal.unrelated.b))}:{})}));
  }
}finally{
  fs.rmSync(dir,{recursive:true,force:true});
}
