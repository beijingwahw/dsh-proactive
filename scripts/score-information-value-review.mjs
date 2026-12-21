// Independent finite enumeration. Does not import the producer or production code.
// Run: node scripts/score-information-value-review.mjs <input.json> <new-score.json>
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-12,`${a} != ${b}`);
export function scoreReview(d){
 assert.equal(d.version,'information-value-review.v1');
 assert.equal(d.classification,'synthetic exhaustive counterexamples; no production reward claim');
 assert.equal(d.productionChanged,false);assert.equal(d.fullProcessAdvantage,null);assert.equal(d.promotionAuthorized,false);
 const s=d.signal;assert.deepEqual(s.prior,[.5,.5]);assert.equal(s.reward,10);assert.equal(s.queryCost,1);assert.equal(s.baselineAction,0);
 const policies=[[0,0],[0,1],[1,0],[1,1]];
 const payoff=p=>[0,1].reduce((v,z)=>v+Number(p[z]===z)*5,0);
 const baseline=payoff([0,0]),potential=Math.max(...policies.map(payoff))-baseline-1;
 near(s.potentialGain,potential);
 assert.deepEqual(s.consumers.map(x=>[x.id,x.actions]),[['uses',[0,1]],['ignores',[0,0]],['inverts',[1,0]]]);
 const consumers=s.consumers.map(c=>{const gross=payoff(c.actions),gain=gross-baseline-1;near(c.gross,gross);near(c.netGain,gain);return {id:c.id,gross,netGain:gain};});
 // Perfectly informed optimal outcomes are [10,10], despite positive EVSI.
 const perfect=[0,1].map(z=>Math.max(...[0,1].map(a=>10*Number(a===z))));
 const mean=perfect.reduce((a,b)=>a+b)/2,variance=perfect.reduce((v,x)=>v+(x-mean)**2,0)/2;
 near(s.perfectRealizedUtilityVariance,variance);
 assert.equal(s.nuisanceRows.length,16);const seen=new Set();
 for(const r of s.nuisanceRows){assert.ok([0,1].includes(r.target)&&Number.isInteger(r.nuisance)&&r.nuisance>=0&&r.nuisance<8);near(r.p,1/16);seen.add(`${r.target}/${r.nuisance}`);}assert.equal(seen.size,16);
 // Enumerate all 256 policies that can see nuisance only, never target.
 const nuisanceValues=Array.from({length:256},(_,mask)=>s.nuisanceRows.reduce((v,r)=>v+r.p*10*Number(((mask>>r.nuisance)&1)===r.target),0));
 const nuisanceGain=Math.max(...nuisanceValues)-baseline-1;near(s.nuisanceGain,nuisanceGain);
 const masses=Array.from({length:8},(_,z)=>s.nuisanceRows.filter(r=>r.nuisance===z).reduce((p,r)=>p+r.p,0));
 const entropy=-masses.reduce((v,p)=>v+p*Math.log2(p),0);near(s.nuisanceEntropyBits,entropy);
 assert.deepEqual(d.delay.map(x=>x.flip),[0,.25,.5,1]);
 const delay=d.delay.map(c=>{assert.equal(c.rows.length,4);const keys=new Set();for(const r of c.rows){
   assert.ok([0,1].includes(r.signal)&&[0,1].includes(r.target));keys.add(`${r.signal}/${r.target}`);
   near(r.p,(r.signal===r.target?1-c.flip:c.flip)/2);assert.deepEqual(r.rewards,[10*Number(r.target===0),10*Number(r.target===1)]);
  }assert.equal(keys.size,4);
  const values=policies.map(p=>c.rows.reduce((v,r)=>v+r.p*r.rewards[p[r.signal]],0));
  const optimalGain=Math.max(...values)-baseline-1,staleGain=values[1]-baseline-1;
  near(c.optimalGain,optimalGain);near(c.staleGain,staleGain);return {flip:c.flip,optimalGain,staleGain};
 });
 const a=d.allocation;assert.deepEqual(a.potentialOutcomes,[[1,1],[1,1],[0,0],[0,0]]);assert.deepEqual(a.quota,[2,2]);assert.equal(a.schedules.length,6);
 const schedules=new Set();let total=0,forced=0;
 for(const r of a.schedules){assert.equal(r.actions.length,4);assert.ok(r.actions.every(x=>x===0||x===1));assert.equal(r.actions.reduce((s,x)=>s+x,0),2);schedules.add(r.actions.join(''));
  // Count compatible whole schedules to derive true conditional probabilities.
  for(let t=0;t<4;t++){
   const compatible=a.schedules.filter(other=>r.actions.slice(0,t).every((x,i)=>other.actions[i]===x));
   const mu=[0,1].map(x=>compatible.filter(other=>other.actions[t]===x).length/compatible.length);
   assert.equal(r.conditional[t].length,2);mu.forEach((p,j)=>near(r.conditional[t][j],p));if(mu.some(p=>p===0))forced++;
  }
  const rewards=[0,1].map(arm=>a.potentialOutcomes.reduce((v,y,t)=>v+Number(r.actions[t]===arm)*y[arm],0)/2);
  near(r.difference,rewards[1]-rewards[0]);total+=r.difference;
 }assert.equal(schedules.size,6);assert.ok(forced>=6);
 near(a.meanRandomizedDifference,total/6);near(a.sequentialDifference,a.schedules.find(x=>x.actions.join('')==='1100').difference);
 assert.equal(a.conditionalSupportComplete,false);near(a.marginalProbability,.5);
 for(let t=0;t<4;t++)near(a.schedules.filter(r=>r.actions[t]===1).length/6,.5);
 const t=d.transport;assert.equal(t.past.length,10);t.past.forEach((r,i)=>assert.deepEqual(r,i<8?[1,0]:[0,1]));
 assert.deepEqual(t.futureA,Array.from({length:6},()=>[1,0]));assert.deepEqual(t.futureB,Array.from({length:6},()=>[0,1]));
 const sums=[0,1].map(a=>t.past.reduce((s,r)=>s+r[a],0)),historicalBest=sums.indexOf(Math.max(...sums));assert.equal(t.historicalBest,historicalBest);
 const futureBest=[t.futureA,t.futureB].map(rows=>{const values=[0,1].map(a=>rows.reduce((s,r)=>s+r[a],0));return values.indexOf(Math.max(...values));});assert.deepEqual(t.futureBest,futureBest);
 const gains=[t.futureA,t.futureB].map(rows=>rows.reduce((v,r)=>v+r[historicalBest]-r[1-historicalBest],0)/rows.length);
 assert.deepEqual(t.historicalChoiceFutureGains,gains);assert.equal(t.futureWinnerIdentifiable,false);
 assert.deepEqual(d.units.before,{baseline:-5,candidate:-1});assert.deepEqual(d.units.after,{baseline:5,candidate:9});
 const ratios=[d.units.before,d.units.after].map(x=>{near(d.units.gain,x.candidate-x.baseline);return x.candidate/x.baseline;});assert.deepEqual(d.units.ratios,ratios);
 const w=d.temperedPrior;assert.deepEqual([w.priorMean,w.priorPrecision,w.noiseVariance,w.feature,w.rewardMean,w.discount],[100,1,1,1,0,.9]);
 assert.equal(w.interpretation,'expected scalar generalized posterior mean; not a performance replication');
 assert.deepEqual(w.checkpoints.map(x=>x.step),[1,10,100,1000]);
 const weighted=w.checkpoints.map(c=>{
  // Directly sum likelihood weights; intentionally do not share the producer's recursion.
  const precision=1+Array.from({length:c.step},(_,i)=>.9**i).reduce((s,x)=>s+x,0),mean=100/precision;
  near(c.precision,precision);near(c.mean,mean);return {step:c.step,precision,mean};
 });const limitingMean=100/(1+1/(1-.9));near(w.limitingMean,limitingMean);
 return {version:'information-value-review-score.v1',classification:d.classification,groups:6,
  information:{potentialGain:potential,consumers,perfectRealizedUtilityVariance:variance,nuisanceEntropyBits:entropy,nuisanceGain},delay,
  trial:{allSchedules:6,meanRandomizedDifference:total/6,sequentialDifference:a.sequentialDifference,forcedConditionalDecisions:forced,conditionalSupportComplete:false},
  transport:{historicalTotals:sums,futureBest,historicalChoiceFutureGains:gains,futureWinnerIdentifiable:false},
  units:{additiveGain:d.units.gain,ratios},temperedPrior:{checkpoints:weighted,limitingMean},
  productionChanged:false,fullProcessAdvantage:null,promotionAuthorized:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [input,output]=process.argv.slice(2);if(!input||!output)throw Error('input and new score path required');
 const score=scoreReview(JSON.parse(fs.readFileSync(input,'utf8')));
 fs.writeFileSync(output,JSON.stringify(score,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({output,groups:score.groups}));
}
