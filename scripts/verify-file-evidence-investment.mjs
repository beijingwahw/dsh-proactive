// node --import tsx scripts/verify-file-evidence-investment.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runWindows,compileFileChangeSkill,exportFileTrajectory,selectFileEvidencePlan} from './file-evidence-fixture.mjs';
import {investmentDraw} from './file-investment-score.mjs';
import {priceInvestment,priceShared} from './file-investment-oracle.mjs';
import {auditHorizonSource,scoreHorizonTraining} from './evidence-horizon-source.mjs';
import {scoreFileTrajectory} from './score-file-trajectory.mjs';
import {confirmation} from './file-evidence-investment-panel.mjs';
import {fit} from './file-evidence-horizon-score.mjs';
import {priceRenewal} from './evidence-renewal-oracle.mjs';
import {investmentQuote,sharedQuote} from '../src/runtime/file-evidence-investment.ts';

const s=['a','b'],version='pair-investment.v1';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b);
// Last training block. B has two 00 pairs and one 11 pair. Seeing
// another 11 unlocks a .125 gain in success probability before sampling.
// A 10 pair provides no usable split. P(11 | first=1) = 2/3.
const label=Array(30).fill(null);
for(const [k,y] of [[0,false],[4,false],[8,true]])label[k]=label[k+2]=y;
label[28]=true;
const quote=(labels,scores={a:2,b:0})=>investmentQuote(s,{a:Array(labels.length).fill(null),b:labels},scores);
const x=quote(label);
assert.equal(x.greedy,'a');
assert.equal(x.preferred,'b');
assert.deepEqual(x.counts.b,[2,0,0,1]);
// Average max(.5,p) at p=.25 and .75 is .625, not .75.
close(x.quotes.b,(10.5*.9*(.625-.5)-.4)*12*2/3);
close(x.costs.b,1.8);
close(x.net.b,.9*(x.quotes.b-2));
close(quote(label.slice(0,28)).quotes.b,.95*.5*x.quotes.b);
for(const replacement of [false,null]){
  const changed=[...label];
  changed[28]=replacement;
  assert.equal(quote(changed).preferred,'a');
  assert.equal(quote(changed).quotes.b,0);
}
// Acquisition that is informative but worth less than a current action.
const weaker=[...label];
weaker[8+2]=false;
weaker[0+2]=true;
weaker[4+2]=true;
assert.equal(quote(weaker).preferred,'b');
const weak=label.slice();
weak[12]=false;
weak[14]=true;
weak[16]=false;
weak[18]=false;
const costly=quote(weak,{a:8.3,b:-2.2});
assert.ok(costly.quotes.b>0&&costly.net.b<0);
assert.equal(costly.preferred,'a');
assert.equal(quote(label.concat(null)).preferred,'a');
assert.throws(()=>quote(Array(32).fill(null)));

// A already has a rule. B can at best tie it after a final observation.
const confirmed=Array(30).fill(null);
for(const i of [0,4,8,24])confirmed[i]=confirmed[i+2]=i>=8;
const matched=Array(30).fill(null);
for(const i of [12,16,20])matched[i]=matched[i+2]=i>=20;
matched[28]=true;
const roles={a:confirmed,b:matched};
assert.equal(investmentQuote(s,roles,{a:2,b:0}).preferred,'b');
const redundant=sharedQuote(s,roles,{a:2,b:0});
close(redundant.baseline,9.375);
assert.equal(redundant.quotes.b,0);
assert.equal(redundant.preferred,'a');
const alone=sharedQuote(s,{a:Array(30).fill(null),b:matched},{a:2,b:0});
assert.equal(alone.preferred,'b');
close(alone.quotes.b,6.25);

// Independent posterior sums on every reachable first/third count total
// and each choice of anchor, including an unobserved first bit.
let cases=0;
for(let k=0;k<8;k++){
  for(let a=0;a<=k;a++)for(let b=0;a+b<=k;b++)for(let c=0;a+b+c<=k;c++)for(let d=0;a+b+c+d<=k;d++){
    const block=(v,w)=>[v,null,w,null];
    const prefix=[a,b,c,d].flatMap((n,i)=>Array(n).fill(block(Boolean(i&2),Boolean(i&1))).flat());
    while(prefix.length<4*k)prefix.push(null);
    for(const anchor of [undefined,null,false,true]){
      const ys=anchor===undefined?prefix:prefix.concat(anchor,null);
      const labels={a:Array(ys.length).fill(null),b:ys};
      const scores={a:1.2,b:cases%2?1.2:0};
      assert.deepEqual(investmentQuote(s,labels,scores),priceInvestment(s,labels,scores));
      cases++;
    }
  }
}
assert.equal(cases,3168);
assert.throws(()=>sharedQuote(s,{a:[true],b:[false]},{a:1,b:0}),/action-only/);
// Enumerate all 8-cell count tables with up to seven completed blocks,
// plus the eight possible prefixes relevant to the price of the next pair.
let sharedCases=0;
function checkHistory(k,remaining,cell,prefixA,prefixB){
  if(cell<8){
    const x=Boolean(cell&2),y=Boolean(cell&1);
    const block=[x,null,y,null],missing=Array(4).fill(null);
    for(let n=0;n<=remaining;n++){
      checkHistory(k,remaining-n,cell+1,prefixA,prefixB);
      prefixA=prefixA.concat(cell<4?block:missing);
      prefixB=prefixB.concat(cell<4?missing:block);
    }
    return;
  }
  const a=prefixA.concat(Array(remaining*4).fill(null));
  const b=prefixB.concat(Array(remaining*4).fill(null));
  const prefixes=[[[],[]],[[null],[null]],[[null,null,null],[null,null,null]]];
  for(const [x,y] of [[null,null],[true,null],[false,null],[null,true],[null,false]]){
    prefixes.push([[x,null],[y,null]]);
  }
  for(const [left,right] of prefixes){
    const labels={a:a.concat(left),b:b.concat(right)};
    assert.equal(labels.a.length,4*k+left.length);
    const scores={a:1,b:sharedCases%3?1:2};
    assert.deepEqual(sharedQuote(s,labels,scores),priceShared(s,labels,scores));
    sharedCases++;
  }
}
for(let k=0;k<8;k++)checkHistory(k,k,0,[],[]);
assert.equal(sharedCases,91520);
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x!==null&&typeof x==='object'
  ?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
function reissue(skill){
  const {digest,...contract}=skill;
  return {...contract,digest:createHash('sha256').update(canonical(contract)).digest('hex')};
}

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-investment-check-'));
try{
  const opts={collect:version,draw:investmentDraw};
  const a='0000001111001111'.repeat(2),b='0101101011110000'.repeat(2);
  const source=await runWindows(dir,a,b,{...opts,restart:true,checkpoints:[2,16,30]});
  const {skill,training}=source;
  const checks=skill.source.records.map(r=>r.priorDecision.context.horizonTraining);
  assert.equal(checks.length,32);
  assert.ok(checks.every(q=>q.preferred===q.greedy));
  assert.ok(checks[2].quotes.a>0&&checks[2].net.a<0);
  assert.equal(checks[2].preferred,'b');
  assert.equal(checks[2].costs.b,0);
  assert.deepEqual(checks[30].counts,{a:[0,0,0,0],b:[0,0,0,0]});
  const summary=scoreHorizonTraining(skill,training);
  assert.equal(summary.verifiedGoalCount,22);
  close(summary.realizedNet,160.6);
  assert.equal(scoreFileTrajectory(training).reason,'requires-horizon-training-audit');
  assert.deepEqual(selectFileEvidencePlan(skill).options,{mode:'full',information:'none',
    informationLookahead:'locked-successor.v1',informationBudget:12});
  const edits=[
    r=>r[2].priorDecision.context.horizonTraining.costs.a=0,
    r=>r[2].decision.context.horizonTraining.quotes.a+=1,
    r=>r[2].priorDecision.context.horizonTraining.preferred='a',
    r=>r[2].decision.context.horizonTraining.net.a=1,
    r=>r[3].decision.context.horizonTraining.counts.b[1]++,
    r=>r[0].priorDecision.context.horizonTraining.reuseGroups++,
    r=>r[6].decision.context.horizonTraining.futureBlocks++,
    r=>delete r[5].decision.behaviorProbabilities,
    r=>r[1].decision.predictions.a=.65,
    r=>r[12].priorDecision.context.horizonTraining.tick--,
    r=>r[12].decision.context.horizonTraining.greedy='a',
    r=>r[6].information.decision.context.quotedCost=0,
  ];
  const metadata={id:skill.id,createdAt:skill.createdAt,validUntil:skill.validUntil};
  for(const [i,edit] of edits.entries()){
    const bad=structuredClone(skill);
    edit(bad.source.records);
    const replacement=reissue(bad);
    const chain=exportFileTrajectory(bad.source);
    assert.notEqual(chain.head,training.head);
    assert.throws(()=>auditHorizonSource(replacement,chain),undefined,'training forgery '+i);
    assert.throws(()=>compileFileChangeSkill(bad.source,metadata));
    assert.throws(()=>selectFileEvidencePlan(replacement));
  }
  await assert.rejects(runWindows(dir,a.slice(0,31),b.slice(0,31),opts),/skill source/);
  await assert.rejects(runWindows(dir,a+'0',b+'0',opts),/training complete/);
  await assert.rejects(runWindows(dir,a,b,{...opts,gap:true}),/cadence/);
  // Force a common history only. At the two actual investment decisions
  // the same interior draw follows whichever distribution was selected.
  const draw=id=>{
    const i=Number(id.slice(6));
    if(i===28||i===30)return 2**47;
    return [0,2,4,6,8,10].includes(i)?2**48-1:0;
  };
  const trainA='1'.repeat(28)+'0101',trainB='0'.repeat(8)+'1'.repeat(24);
  const active=await runWindows(dir,trainA,trainB,{collect:'pair-budget.v1',draw,restart:true,checkpoints:[28,30]});
  const sharedEdits=[
    r=>r[28].decision.context.horizonTraining.baseline++,
    r=>r[28].priorDecision.context.horizonTraining.baseline++,
    r=>r[30].priorDecision.context.horizonTraining.version=version,
    r=>r[30].decision.context.horizonTraining.preferred='a',
  ];
  for(const edit of sharedEdits){
    const bad=structuredClone(active.skill);
    edit(bad.source.records);
    const chain=exportFileTrajectory(bad.source);
    assert.notEqual(chain.head,active.training.head);
    assert.throws(()=>auditHorizonSource(reissue(bad),chain));
    assert.throws(()=>compileFileChangeSkill(bad.source,metadata));
  }
  const greedy=await runWindows(dir,trainA,trainB,{draw});
  const gains=[];
  for(const idx of [28,30]){
    const r=active.skill.source.records[idx],q=r.priorDecision.context.horizonTraining;
    assert.equal(q.greedy,'a');
    assert.equal(q.preferred,'b');
    assert.equal(r.decision.chosenModel,'b');
    assert.equal(r.verdict.goalAchieved,true);
    assert.ok(q.costs.b>0&&q.net.b>0);
    assert.deepEqual(r.decision.context.horizonTraining,q);
    assert.deepEqual(r.decision.behaviorProbabilities,r.priorDecision.behaviorProbabilities);
    close(r.decision.behaviorProbabilities.b,.95);
    gains.push(q.net.b);
  }
  const prior=greedy.skill.source.records[28];
  assert.equal(prior.decision.chosenModel,'a');
  assert.equal(prior.verdict.goalAchieved,false);
  assert.equal(prior.decision.context.actionRandomization.numerator,2**47);
  close(selectFileEvidencePlan(active.skill).values.b,9.375);
  close(selectFileEvidencePlan(greedy.skill).values.b,0);
  // Force B coverage to check the other deployment branch. Changing all
  // unseen A labels cannot change a single training estimate or quote.
  const trace='0000010110101111'.repeat(2);
  const covered=await runWindows(dir,a,trace,{collect:version});
  const inv=await runWindows(dir,a.replace(/[01]/g,x=>x==='1'?'0':'1'),trace,{collect:version});
  const forecasts=x=>x.skill.source.records.map(r=>[r.priorDecision.predictions,r.priorDecision.context.horizonTraining]);
  assert.deepEqual(forecasts(covered),forecasts(inv));
  const plan=selectFileEvidencePlan(covered.skill);
  assert.equal(plan.options.informationLookahead,'evidence-renewal-myopic.v1');
  assert.equal(plan.values.a,0);
  close(plan.values.b,(10.5*.9/6-.4)*12);
  // The fourth confirmation row supports a B rule but the real planner
  // gains no information value relative to using action feedback alone.
  const row=confirmation()[3];
  const missed=await runWindows(dir,row.trainA,row.trainB,{collect:'pair-budget.v1',draw:investmentDraw});
  const oldPlan=selectFileEvidencePlan(missed.skill);
  assert.equal(oldPlan.values.b,9.375);
  assert.equal(oldPlan.options.information,'value');
  function checkDeployment(src,expected){
    const checked=selectFileEvidencePlan(src.skill,'file-evidence-plan.v2');
    const {scopes,labels,changes}=auditHorizonSource(src.skill,src.training);
    const profile=Object.fromEntries(scopes.map(s=>[s,fit(labels[s])]));
    const ref=priceRenewal({scopes,profile,changes,masks:{a:'',b:''},remaining:3,tick:0,reads:1,
      renewal:{episode:0,episodes:12,mode:'myopic',belief:{a:.9,b:.9}}});
    const gain=ref.returns[ref.selected]-ref.never;
    assert.equal(checked.version,'file-evidence-plan.v2');
    assert.equal(checked.review.firstChoice,ref.selected);
    close(checked.review.withReadOption,ref.returns[ref.selected]);
    close(checked.review.withoutReads,ref.never);
    close(checked.review.gain,gain);
    assert.equal(checked.options.information,expected);
    return checked;
  }
  const declined=checkDeployment(missed,'none');
  const accepted=checkDeployment(covered,'value');
  assert.ok(accepted.review.gain>0);
  assert.throws(()=>selectFileEvidencePlan(covered.skill,'other'));
  const trial=await runWindows(dir,'000111'.repeat(6),'101010'.repeat(6),{source:covered,episodes:12,
    lookahead:plan.options.informationLookahead,information:plan.options.information});
  const scored=scoreFileTrajectory(trial.exported,{horizonSource:covered,minSamples:36,minEss:36});
  assert.ok(scored.identifiable,scored.reason);
  close(scored.realizedNet,10.5*trial.goals-2.2*36-.4*trial.reads);
  assert.ok(trial.reads>0);
  assert.equal(scoreFileTrajectory(trial.exported,{horizonSource:source}).identifiable,false);
  console.log(JSON.stringify({status:'PASS',cases,sharedCases,mutations:edits.length+sharedEdits.length,quoted:x.quotes.b,net:x.net.b,gains,
    declined:declined.review,accepted:accepted.review,
    ordinaryFixture:summary.verifiedGoalCount,forcedCoverageReads:trial.reads}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
