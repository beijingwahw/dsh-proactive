import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {auditHorizonSource} from './evidence-horizon-source.mjs';
import {crossForecast,fitCross,priceCross,exactForecast} from './evidence-cross-role-oracle.mjs';
import {makeFilterOracle,filterForecast,partitionKind} from './evidence-joint-filter-oracle.mjs';
import {makePartitionOracle} from './evidence-partition-oracle.mjs';
import {horizonPosterior,priceHorizon} from './evidence-horizon-oracle.mjs';
import {advanceDuration,advanceOpenRenewal,advanceRenewal,initialDuration,jointActionMode,priceRenewal,renewalForecast} from './evidence-renewal-oracle.mjs';
import {inspectTrajectoryOutcome} from './file-trajectory-evidence.mjs';
import {auditFileActionReceipt,independentActionLaw} from './lib/file-action-audit.mjs';

import {auditSynergy,auditForecast,auditPrice,auditDepth} from './evidence-synergy-oracle.mjs';
const synergy=m=>m==='synergy'||m==='synergyMyopic';
const renewalModes=new Map([
  ['evidence-synergy.v1','synergy'],['evidence-synergy-myopic.v1','synergyMyopic'],
  ['evidence-renewal.v1','adaptive'],
  ['evidence-renewal-duration.v1','duration'],
  ['evidence-renewal-open.v1','open'],
  ['evidence-renewal-myopic.v1','myopic'],
  ['evidence-renewal-frozen.v1','frozen'],
  ['evidence-stream.v1','stream'],
  ['evidence-stream-source.v1','source'],
  ['evidence-stream-joint.v1','joint'],
  ['evidence-reliability.v1','reliable'],
  ['evidence-reliability-source.v1','reliableSource'],
  ['evidence-reliability-guard.v1','guard'],
  ['evidence-joint-action.v1','jointAction'],
  ['evidence-joint-action-source.v1','jointActionSource'],
  ['evidence-cross-role.v1','cross'],
  ['evidence-cross-role-source.v1','crossSource'],
  ['evidence-cross-role-local.v1','crossLocal'],
  ['evidence-marginal.v1','marginal'],
  ['evidence-marginal-source.v1','marginalSource'],
  ['evidence-marginal-local.v1','marginalLocal'],
  ['evidence-joint-filter.v1','filter'],
  ['evidence-joint-filter-local.v1','filterLocal'],
  ['evidence-joint-filter-source.v1','filterSource'],
  ['evidence-joint-filter-sparse.v1','filterSparse'],
  ['evidence-contingent.v1','contingent'],
  ['evidence-contingent-source.v1','contingentSource'],
  ['evidence-contingent-sparse.v1','contingentSparse'],
  ['evidence-contingent-sparse-source.v1','contingentSparseSource'],
  ['evidence-partition.v1','partition'],
  ['evidence-partition-reserve.v1','partitionReserve'],
  ['evidence-partition-source.v1','partitionSource'],
  ['evidence-partition-fixed.v1','partitionFixed'],
  ['evidence-partition-stable.v1','partitionStable'],
]);
export const renewalPlans=Object.freeze([...renewalModes.keys()]);
const table=(keys,value)=>Object.fromEntries(keys.map(k=>[k,value(k)]));
const close=(actual,expected)=>assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<1e-9);
const grid=Array.from({length:16},(_,j)=>j.toString(2).padStart(4,'0'));

// Fit from externally supplied raw training records, never from the weights
// in the target receipts. Missing labels have no vote in the support test.
export function fit(labels){
  const episodes=[];
  for(let j=0;j<labels.length;j+=4){
    const mask=labels.slice(j,j+4).map(x=>x===null?'?':String(+x)).join('').padEnd(4,'?');
    if(mask!=='????')episodes.push(mask);
  }
  const matrix=f=>Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>f(i,j)));
  const counts=matrix((i,j)=>['00','01','10','11'].map(pair=>
    i<j?episodes.filter(row=>row[i]+row[j]===pair).length:0));
  const supported=matrix((i,j)=>[0,2].every(k=>counts[i][j][k]+counts[i][j][k+1]>=2));
  const rows=episodes.map(row=>grid.map(word=>[...row].every((x,i)=>x==='?'||word[i]===x)));
  let weights=grid.map(()=>1/16);
  for(let round=0;round<12;round++){
    const evidence=rows.map(row=>row.reduce((z,valid,k)=>valid?z+weights[k]:z,0));
    weights=weights.map((p,k)=>rows.reduce((n,row,r)=>row[k]?n+p/evidence[r]:n,1/8)/(rows.length+2));
  }
  return {counts,supported,weights};
}

// Reconstruct one role's model from audited labels. A complete triple of
// positions may contain missing observations. Keep those groups for the
// transition clock. The fourth training position never enters this model.
export function fitStream(labels,groups){
  return fitSignedPairs(labels,groups,[19n]);
}

export function fitReliability(labels,groups){
  return fitSignedPairs(labels,groups,[13n,16n,19n]);
}

function fitSignedPairs(labels,groups,rates){
  assert.ok(Array.isArray(labels)&&labels.length===32&&Array.from(labels).every(x=>x===null||typeof x==='boolean'));
  assert.ok(Array.isArray(groups)&&groups.length<=42&&Array.from(groups).every(row=>typeof row==='string'&&/^[01?]{3}$/.test(row)));
  const train=Array.from({length:8},(_,i)=>labels.slice(4*i,4*i+3).map(x=>x===null?'?':String(+x)).join(''));
  const rows=[...train,...groups];
  const pairs=[[0,1],[0,2],[1,2]];
  const counts=Array.from({length:4},()=>Array.from({length:4},()=>[0,0,0,0]));
  for(const [i,j] of pairs){
    counts[i][j]=['00','01','10','11'].map(bits=>rows.filter(row=>row[i]+row[j]===bits).length);
  }
  const supported=counts.map(line=>line.map(c=>c.some(n=>n>0)));

  // Likelihood ratios in tenths. A missing endpoint contributes the
  // same likelihood as the independent hypothesis, including on resets.
  const ratios=(row,rate)=>[10n,...pairs.flatMap(([i,j])=>{
    const bits=row[i]+row[j];
    if(bits.includes('?'))return [10n,10n];
    return bits==='00'||bits==='11'?[rate,20n-rate]:[20n-rate,rate];
  })];
  // Enumerate all seven possible next hypotheses from each current one.
  // The transition rows sum to 240, combining a 19/20 self-transition
  // and a 1/20 restart from the original distribution in twelfths.
  const prior=[6n,1n,1n,1n,1n,1n,1n];
  const transitions=prior.map((_,i)=>prior.map((p,j)=>p+(i===j?19n*12n:0n)));
  const total=v=>v.reduce((s,n)=>s+n,0n);
  // Each persistent rate has its own seven-state transition matrix.
  // Their unnormalized masses include the accumulated likelihood of
  // the observed history. Restarting a pair never resets the rate.
  const mass=rates.flatMap(rate=>{
    let state=prior;
    for(const row of rows){
      const likelihood=ratios(row,rate);
      state=prior.map((_,j)=>total(state.map((p,i)=>p*likelihood[i]*transitions[i][j])));
    }
    return state;
  });
  // Normalize only once. Keep integer arithmetic through the final
  // rounding step so that equally likely words cannot acquire a bias.
  const unit=10n**12n,denominator=total(mass);
  const nearest=(x,y)=>x/y+BigInt(2n*(x%y)>=y);
  const units=mass.map(p=>nearest(p*unit,denominator));
  units[0]=unit-total(units.slice(1));
  const asProbability=n=>Number(n)/1e12;
  const posterior=units.map(asProbability);
  const weights=grid.map(word=>{
    const likelihood=rates.flatMap(rate=>ratios(word,rate));
    return asProbability(nearest(total(likelihood.map((r,i)=>r*units[i])),160n));
  });
  const profile={counts,supported,weights,posterior};
  if(rates.length===1)return profile;
  const reliability=rates.map((_,i)=>asProbability(total(units.slice(7*i,7*i+7))));
  return {...profile,reliability};
}

// A pair comparison often revisits a full run. Cache only numerical oracle
// results keyed by independently reconstructed inputs. Every recorded
// forecast, decision, attempt and executed result must still be audited.
const quotes=new Map();
function price(input){
  if(synergy(input.renewal?.mode))return auditPrice(input);
  if(!input.renewal){
    const offer=priceHorizon(input);
    const never=input.reads?priceHorizon({...input,reads:0}).returns.none:offer.returns.none;
    return {...offer,never};
  }
  const key=JSON.stringify(input);
  if(!quotes.has(key)){
    if(quotes.size>=256)quotes.delete(quotes.keys().next().value);
    quotes.set(key,crossMode(input.renewal.mode)?priceCross(input):priceRenewal(input));
  }
  return quotes.get(key);
}

const conditional=mode=>synergy(mode)||!!partitionKind(mode)||['contingent','contingentSource','contingentSparse','contingentSparseSource'].includes(mode);
const filterMode=mode=>conditional(mode)||['filter','filterSource','filterLocal','filterSparse'].includes(mode);
const marginalMode=mode=>filterMode(mode)||['marginal','marginalSource','marginalLocal'].includes(mode);
const crossMode=mode=>marginalMode(mode)||['cross','crossSource','crossLocal'].includes(mode);
const optimizes=mode=>crossMode(mode)||jointActionMode(mode);
const reliableMode=mode=>optimizes(mode)||['reliable','reliableSource','guard'].includes(mode);
function checkJointOffer(logged,offer,keys,prior,scopes){
  const {offers,...identity}=logged;
  assert.deepEqual(identity,{version:'joint-action-observation.v1',committed:offer.selected});
  assert.deepEqual(Object.keys(offers).sort(),[...keys].sort());
  const {greedy}=offer.experiment;
  const other=scopes.find(s=>s!==greedy);
  // Price the current goal under the law attached to each alternative.
  // A committed read has no right to choose again after seeing its result.
  return table(keys,k=>{
    const expected=offer.joint.offers[k];
    assert.deepEqual(Object.keys(offers[k]).sort(),[...scopes].sort());
    for(const s of scopes)close(offers[k][s],expected[s]);
    const best=expected[other]-expected[greedy]>1e-10?other:greedy;
    const law=independentActionLaw(scopes,best).probabilities;
    if(k===offer.selected)assert.deepEqual(law,prior.behaviorProbabilities);
    return scopes.reduce((n,s)=>n+prior.predictions[s]*law[s],0);
  });
}
function checkOffer(query,prior,input,policy,version,offer){
  const {returns,selected,never}=offer;
  const keys=Object.keys(returns);
  const {returns:logged,optionValue,policyReturn,never:base,...plan}=query.context.learningRollout;
  const r=input.renewal;
  const joint=optimizes(r?.mode);
  let jointPredictions;
  if(offer.contingent){
    const {action,expected,branches,neverGivenAction,version:branchVersion}=offer.contingent;
    const loggedBranch=plan.contingent;
    assert.deepEqual(Object.keys(loggedBranch).sort(),Object.keys(offer.contingent).sort());
    assert.equal(loggedBranch.action,action);
    assert.equal(loggedBranch.version,branchVersion);
    assert.ok(!keys.includes('inspect:'+action));
    close(loggedBranch.expected,expected);
    close(loggedBranch.neverGivenAction,neverGivenAction);
    assert.deepEqual(Object.keys(loggedBranch.branches),input.scopes);
    for(const s of input.scopes){
      assert.deepEqual(Object.keys(loggedBranch.branches[s]),Object.keys(branches[s]));
      for(const k of Object.keys(branches[s]))close(loggedBranch.branches[s][k],branches[s][k]);
    }
    delete plan.contingent;
    jointPredictions=table(keys,()=>prior.predictions[action]);
  }else if(joint){
    jointPredictions=checkJointOffer(plan.joint,offer,keys,prior,input.scopes);
    delete plan.joint;
    if(policy==='none')assert.deepEqual(keys,['none']);
  }
  if(r?.mode==='guard'){
    const {deltas,...rest}=plan.guard;
    assert.deepEqual(rest,{version:'fixed-law-nine-worlds.v1',nominal:offer.guard.nominal});
    assert.deepEqual(Object.keys(deltas).sort(),[...keys].sort());
    for(const key of keys){
      assert.ok(Array.isArray(deltas[key])&&deltas[key].length===9);
      offer.guard.deltas[key].forEach((x,i)=>close(deltas[key][i],x));
    }
    delete plan.guard;
  }
  if(r?.mode==='stream'||r?.mode==='source')assert.equal(query.context.assumption,
    'three-window groups, at most one read, one independent or signed pair model per role, 0.05 reset between fitted groups');
  if(r?.mode==='joint')assert.equal(query.context.assumption,
    'independent roles, fixed reliability 0.95, signed pair reset 0.05, one read per three tasks');
  if(synergy(r?.mode))assert.equal(query.context.assumption,
    'delayed parity, complementary targets, fresh timely future windows, one peer read per group');
  else if(r?.mode==='partitionReserve')assert.equal(query.context.assumption,
    'signed partition, up to 1/2 inspection dropout in planning, fee and grant lost on dropout, locked action, one peer read per group');
  else if(partitionKind(r?.mode))assert.equal(query.context.assumption,
    'signed partition, 1/16 copy error, locked action draw, one optional peer read per three windows');
  else if(conditional(r?.mode))assert.equal(query.context.assumption,
    'joint filter, locked action draw, inspect only the other role before outcomes, one read per three windows');
  else if(filterMode(r?.mode))assert.equal(query.context.assumption,
    'joint posterior for two signed relations across groups, independent 0.05 resets, latent revision validity, three-window action and read');
  else if(marginalMode(r?.mode))assert.equal(query.context.assumption,
    'lagged role evidence, latent validity even without change, joint three-window marginalization, optional read');
  else if(crossMode(r?.mode))assert.equal(query.context.assumption,
    'lagged role evidence, hidden parents neutral, conditionally independent current labels, joint action and optional read');
  else if(joint)assert.equal(query.context.assumption,
    'joint preference and optional read, locked before observation, three tasks, persistent reliability');
  else if(reliableMode(r?.mode))assert.equal(query.context.assumption,
    'independent roles, persistent reliability in 0.65/0.8/0.95, signed pair reset 0.05, one read per three tasks');
  const horizon=synergy(r?.mode)?3*auditDepth(r)-input.tick:r?3-input.tick+(['adaptive','open','duration'].includes(r.mode)&&r.episode+1<r.episodes?3:0):input.remaining;
  assert.deepEqual(plan,{version,horizon,remainingReads:input.reads,remainingTasks:input.remaining,
    currentActionGain:0,optimal:selected,verifiedReturn:false,nextTaskAt:prior.context.windowStart+3000,
    learningAt:prior.context.windowEnd});
  close(base,never);
  close(optionValue,returns.none-(offer.contingent?.neverGivenAction??never));
  assert.deepEqual(query.candidates,keys);
  assert.deepEqual(Object.keys(logged).sort(),[...keys].sort());
  assert.deepEqual(Object.keys(query.context.predictedGain).sort(),[...keys].sort());
  assert.equal(query.context.quotedCost,.4);
  assert.equal(query.context.unit,'work-credit');
  assert.equal(query.context.parentDecisionId,prior.id);
  assert.deepEqual(query.context.priorPredictions,prior.predictions);
  assert.equal(query.context.randomization,undefined);
  const chosen=policy==='none'?'none':selected;
  close(policyReturn,policy==='none'&&!offer.contingent?never:returns[chosen]);
  assert.equal(query.chosenModel,chosen);
  assert.deepEqual(query.behaviorProbabilities,table(keys,k=>Number(chosen===k)));
  const current=input.scopes.reduce((n,s)=>n+prior.predictions[s]*prior.behaviorProbabilities[s],0);
  assert.deepEqual(query.predictions,jointPredictions??table(keys,()=>current));
  for(const key of keys){
    close(logged[key],returns[key]);
    close(query.context.predictedGain[key],returns[key]-returns.none);
  }
}

function checkExperiment(scopes,actual,expected){
  if(!expected){
    assert.equal(actual,undefined);
    return;
  }
  const {values,...choice}=actual;
  assert.deepEqual(choice,{greedy:expected.greedy,preferred:expected.preferred});
  assert.deepEqual(Object.keys(values).sort(),[...scopes].sort());
  for(const s of scopes)close(values[s],expected.values[s]);
}

function feedback(event,outcome,s){
  const {query,observation,task,baseline}=event.evidence.raw;
  const bytes=observation.files[s],read=query?.observation;
  if(bytes===baseline[s]||observation.at>task.deadlineAt)return '?';
  if(s===event.receipt.chosenModel){
    let manifest;
    try{manifest=JSON.parse(observation.artifact);}catch{/* malformed result is not a validity label */}
    if(manifest?.version==='valid-config-change.v1'&&manifest.taskId===event.taskId&&manifest.scope===s&&
       manifest.decisionId===event.receipt.id&&manifest.operationId===event.operationId&&
       manifest.digest===createHash('sha256').update(Buffer.from(bytes,'base64')).digest('hex'))return String(outcome.goal);
  }
  return read?.scope===s&&read.bytes===bytes&&read.at<=task.deadlineAt?String(+read.qualifies):'?';
}

function auditEpisode({events,operations,tenantId},{training,skill}){
  const {scopes,labels,changes,cutoff}=auditHorizonSource(skill,training);
  const masks=table(scopes,()=>'');
  const length=events.length;
  assert.ok(length>=1&&tenantId!==training.tenantId);
  const anchor={id:skill.id,digest:skill.digest,sourceTenant:training.tenantId,sourceCutoff:cutoff,resourceBudget:skill.executionBudget};
  const first=events[0].originalReceipt.context;
  const {informationPolicy:policy,actionEntropy,conditionalMemory,informationLookahead:version}=first;
  const mode=renewalModes.get(version);
  const reliable=reliableMode(mode);
  const stream=mode==='stream'||mode==='source'||mode==='joint'||reliable;
  const refit=reliable?fitReliability:mode==='joint'
    ?(ys,past)=>({...fitStream(ys,past),reliability:[1]}):fitStream;
  const groups=stream?table(scopes,()=>[]):undefined;
  const cross=crossMode(mode);
  const local=mode==='crossLocal'||mode==='marginalLocal';
  const partition=partitionKind(mode);
  const filter=partition?makePartitionOracle():filterMode(mode)?makeFilterOracle():null;
  const kind=partition??(mode==='filterLocal'?'local':mode?.includes('Sparse')?'sparse':'full');
  const update=()=>synergy(mode)?auditSynergy(scopes,groups):filter?filter(labels,groups,scopes,kind):fitCross(labels,groups,scopes,local);
  let profile=cross?update():table(scopes,s=>groups?refit(labels[s],groups[s]):fit(labels[s]));
  const episodes=mode?length/3:1;
  assert.ok(mode?Number.isInteger(episodes)&&episodes<=42:version==='evidence-horizon.v1'&&length<=4);
  assert.ok(['value','none'].includes(policy));
  assert.deepEqual(conditionalMemory,skill.source.config.conditionalMemory);
  const suffix='/'+version+'/query-budget.'+episodes+'/coupled-task-evidence.v1/half-life.'+conditionalMemory.halfLifeTasks+
    '/epsilon-uniform-48.v1'+(actionEntropy?'/action-entropy.'+actionEntropy.sourceId:'');
  const composition=mode?'renewed-episode-marginal.v1':'fitted-episode-marginal.v1';
  const open=mode==='open';
  let spent=0,localSpent=0;
  let {belief,duration}=mode==='duration'?initialDuration(scopes):{belief:table(scopes,()=>mode==='frozen'||stream?1:open ? .75 : .9)};
  let unrelated=open?table(scopes,()=>.15):undefined;
  for(const [index,event] of events.entries()){
    const {originalReceipt:prior,receipt:action,queryReceipt:query,evidence}=event;
    const {task,baseline,observation,query:read}=evidence.raw;
    const tick=mode?index%3:index,remaining=length-index,reads=1-localSpent;
    const allowance={version:'file-information-budget.v1',limit:episodes,spent,remaining:episodes-spent};
    const available=Number(allowance.remaining>0);
    // A mean alone cannot certify a posterior over transition rates. Keep
    // both vectors for every role in the independently reconstructed state.
    const renewal=mode?{episode:Math.floor(index/3),episodes,mode,belief,reads,
      ...(open?{unrelated}:{}),...(mode==='duration'?{duration}:{})}:undefined;
    const input={scopes,profile,masks,tick,changes,remaining,reads,renewal,
      ...(conditional(mode)?{draw:prior.context.lockedActionDraw.numerator}:{}),
      ...(optimizes(mode)?{disableReads:policy==='none'}:{})};
    const exact=synergy(mode)?auditForecast(scopes,profile,masks):filter?filterForecast(scopes,profile,masks):marginalMode(mode)?exactForecast(scopes,profile,masks):null;
    const current=exact?exact.validity:cross?crossForecast(scopes,profile,masks):null;
    if(exact)renewal.both=exact.both;
    const forecast=cross?{validity:current,source:current,alternate:{...current}}:mode?renewalForecast(input):{validity:horizonPosterior(input)};
    const {validity,source,alternate,neutral}=forecast;
    const offer=price(input);
    const experiment=policy==='value'||optimizes(mode)?offer.experiment:undefined;
    const horizon={version,tick,masks,profile,...(mode?{renewal:{...renewal,source,alternate,...(open?{neutral}:{})}}:{})};
    const forecasts=table(scopes,s=>(1+changes[s].filter(Boolean).length)/(2+changes[s].length));
    assert.ok(!training.events.some(e=>e.taskId===event.taskId));
    assert.ok(task.phase==='eval'&&task.windowStart===first.windowStart+3000*index&&prior.at>=skill.createdAt&&
      prior.at<skill.validUntil&&task.windowStart<skill.validUntil&&task.windowStart>=skill.createdAt);
    if(index){
      const previous=events[index-1].evidence.raw.observation;
      assert.ok(prior.at>=previous.at);
      assert.deepEqual(baseline,previous.files);
    }
    // Even when action and read are chosen jointly, the final action law
    // is determined before inspecting the bytes or sampling the outcome.
    if(mode){
      const scores=scopes.map(s=>{
        const p=forecasts[s]*validity[s];
        return 10*p-.2-.1-1-.4-.5*(1-p);
      });
      const greedy=scopes[Number(scores[1]>scores[0])];
      if(experiment)assert.equal(experiment.greedy,greedy);
      const best=experiment?.preferred??greedy;
      auditFileActionReceipt(prior,{stage:'prior',best,entropy:actionEntropy});
      auditFileActionReceipt(action,{stage:'action',best,entropy:actionEntropy});
      assert.deepEqual(prior.context.lockedActionDraw,action.context.actionRandomization);
      assert.deepEqual(action.context.lockedActionDraw,action.context.actionRandomization);
      assert.equal(action.context.actionLawSource,prior.id);
      if(offer.contingent)assert.equal(action.chosenModel,offer.contingent.action);
    }
    for(const d of [prior,action]){
      const c=d.context;
      assert.equal(d.policyVersion,'valid-config-change.v1/full/task-window.v1/skill.'+skill.digest+'/inspection.'+policy+suffix);
      assert.deepEqual(d.candidates,scopes);
      assert.deepEqual(c.skill,anchor);
      const {experiment:logged,...state}=c.horizon;
      assert.deepEqual(state,horizon);
      checkExperiment(scopes,logged,experiment);
      assert.equal(c.conditionalEvidence,undefined);
      assert.equal(c.policyDefinitionHash,undefined);
      assert.equal(c.worldForecastTarget,'baseline-change-given-file-task');
      assert.deepEqual(c.resourceBudget,{unit:'work-credit',total:2.2+.4*available,modelTokens:0,actionAttempts:1,informationAttempts:available});
      assert.deepEqual(c.conditionalMemory,conditionalMemory);
      assert.deepEqual(c.actionEntropy,actionEntropy);
      assert.deepEqual(c.informationAllowance,allowance);
      assert.deepEqual(c.rawPredictions,forecasts);
      assert.deepEqual(c.conditionalPredictions,validity);
      assert.equal(c.parameterAt,task.windowStart);
      assert.deepEqual(c.windowForecast,{context:'file-task/1000',horizonMs:1000,at:task.windowStart,priorAlpha:1,priorBeta:1,maxRecent:32,
        predictions:forecasts,samples:table(scopes,s=>changes[s].length)});
      assert.ok(c.remainingTasks===remaining&&c.nextTaskAt===task.windowStart+3000&&c.informationPolicy===policy&&
        c.mode==='full'&&c.metric==='valid-config-change.v1'&&c.predictionComposition===composition&&
        c.informationLookahead===version&&c.actionSampling==='epsilon-uniform-48.v1');
      for(const [k,v] of Object.entries(task))assert.equal(c[k],v);
      const cost=d===action ? .4*(evidence.queryAttemptCount??0):0;
      const seen=d===action?read?.observation:null;
      const expected=table(scopes,s=>{
        if(seen?.scope===s)return Number(seen.qualifies);
        if(!filter||!seen||seen.bytes===baseline[seen.scope])return forecasts[s]*validity[s];
        const yes=seen.qualifies?exact.both:validity[s]-exact.both;
        const total=seen.qualifies?validity[seen.scope]:1-validity[seen.scope];
        assert.ok(yes>=0&&yes<=total&&total>0);
        return forecasts[s]*(yes/total);
      });
      assert.deepEqual(d.predictions,expected);
      for(const [s,p] of Object.entries(expected))close(c.expectedNetValue[s],10*p-.2-.1-1-.4-.5*(1-p)-cost);
    }
    assert.deepEqual(query.context.informationAllowance,allowance);
    assert.deepEqual(query.context.resourceBudget,prior.context.resourceBudget);
    assert.deepEqual(query.budget,prior.budget);
    assert.equal(query.policyVersion,'file-information.v1/'+policy+suffix);
    checkOffer(query,prior,input,policy,version,offer);
    const outcome=inspectTrajectoryOutcome(event,operations);
    assert.ok(outcome.ok&&(outcome.goal===0||outcome.goal===1));
    const attempts=evidence.queryAttemptCount??0;
    assert.equal(attempts,Number(query.chosenModel!=='none'));
    assert.ok(attempts<=reads&&attempts<=allowance.remaining);
    spent+=attempts;
    localSpent+=attempts;
    const observed=table(scopes,s=>feedback(event,outcome,s));
    for(const s of scopes){
      masks[s]+=observed[s];
      changes[s]=[...changes[s].slice(-31),observation.files[s]!==baseline[s]];
    }
    if(mode&&tick===2){
      // Update only after auditing all three decisions and the matching
      // final settlement. No label from this group can refit its own prior.
      if(cross){
        if(!mode.endsWith('Source')){
          for(const s of scopes)groups[s].push(masks[s]);
          profile=update();
        }
      }else if(mode==='stream'||mode==='joint'||mode==='reliable'||mode==='guard'||mode==='jointAction'){
        for(const s of scopes){
          groups[s].push(masks[s]);
          profile[s]=refit(labels[s],groups[s]);
        }
      }else if(mode==='duration'){
        ({belief,duration}=advanceDuration(duration,source,alternate,observed));
      }else if(open){
        ({belief,unrelated}=advanceOpenRenewal(belief,unrelated,source,alternate,neutral,observed));
      }else belief=advanceRenewal(belief,source,alternate,observed,mode);
      localSpent=0;
      for(const s of scopes)masks[s]='';
    }
  }
  assert.equal(operations.records.length,length+spent);
}

export function verifyEvidenceHorizon(exported,source){
  if(!source)return {ok:false,reason:'missing-horizon-source'};
  try{
    auditEpisode(exported,source);
    return {ok:true};
  }catch{
    return {ok:false,reason:'invalid-horizon-evidence'};
  }
}






