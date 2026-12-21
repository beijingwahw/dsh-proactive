// Run: node --import tsx scripts/verify-ope-identifiability.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ois, tabularPolicy, empiricalBernsteinCI } from '../src/core/off-policy-evaluation.ts';
import { pdisEpisodeValue, safePolicyImprove } from '../src/core/safe-policy-improvement.ts';
import { offlinePolicyAudit, safeImprovementGate } from '../src/engines-frontier/autonomy25.ts';
const results=[];function check(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message.slice(0,500)});}}
const episode={states:[0,1],actions:[0],rewards:[1]},episodes=Array.from({length:40},()=>structuredClone(episode));
const policy=row=>tabularPolicy([row,row]),mu=policy([1,0]),pi=policy([0.5,0.5]);
check('support includes unchosen target actions, not only the sampled action',()=>{assert.throws(()=>ois(episodes,pi,mu),/support|支撑|覆盖/);assert.throws(()=>pdisEpisodeValue(episode,pi,mu,1),/support|支撑|覆盖/);});
check('state-independent callbacks cannot hide incompatible action spaces',()=>{assert.throws(()=>ois(episodes,policy([0.5,0.5]),policy([0.5,0.25,0.25])));assert.throws(()=>pdisEpisodeValue(episode,policy([0.5,0.5]),policy([0.5,0.25,0.25]),1));});
check('constant observed samples cannot establish a zero-width population confidence interval',()=>{assert.throws(()=>empiricalBernsteinCI([1,1,1],0.05),/bound|界/);});
check('known bounds must contain actual samples',()=>{assert.throws(()=>empiricalBernsteinCI([2,2],0.05,{lower:0,upper:1}));});
check('negative outcomes retain valid known-range uncertainty',()=>{const ci=empiricalBernsteinCI([-2,-2,-2],0.05,{lower:-3,upper:1});assert.equal(ci.mean,-2);assert.equal(ci.range,4);assert.ok(ci.radius>0);assert.ok(ci.lower<-2&&ci.upper>-2);});
const safe={episodes,candidate:pi,baseline:policy([0.25,0.75]),behavior:pi,estimator:(_episode,target)=>target===pi?2:1};
check('missing return bounds cannot issue a safe-improvement certificate',()=>{const verdict=safePolicyImprove(safe);assert.equal(verdict.accepted,false);assert.equal(verdict.reason,'unknown-return-bounds');assert.equal(verdict.lcb,-Infinity);assert.equal(verdict.ucb,Infinity);});
check('a claimed paired-return bound cannot exclude the observed difference',()=>{assert.throws(()=>safePolicyImprove({...safe,diffBounds:{lower:-0.2,upper:0.2}}));});
check('legacy consultation cannot manufacture precise evidence without supplied population bounds',()=>{assert.equal(offlinePolicyAudit(episodes,pi,pi),undefined);assert.equal(safeImprovementGate(episodes,pi,pi,pi),undefined);});
check('nominal sample count cannot hide one dominating importance weight',()=>{
 const skewed=policy([0.01,0.99]),target=policy([1,0]);const data=Array.from({length:100},(_,i)=>({states:[0,1],actions:[i===0?0:1],rewards:[1]}));
 assert.equal(offlinePolicyAudit(data,target,skewed,{contributionBounds:{lower:0,upper:100}}),undefined);
 assert.equal(safeImprovementGate(data,target,skewed,skewed,{diffBounds:{lower:-1,upper:99}}),undefined);
});
for(const r of results)console.log(`${r.passed?'PASS':'FAIL'} ${r.name}${r.error?`: ${r.error}`:''}`);
const i=process.argv.indexOf('--report');if(i>=0)fs.writeFileSync(process.argv[i+1],JSON.stringify({suite:'ope-identifiability',results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
