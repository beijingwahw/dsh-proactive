// Synthetic design counterexamples, not runtime/LLM performance measurements.
// Run: node scripts/run-information-value-review.mjs <new-output.json>
import fs from 'node:fs';
const output=process.argv[2];if(!output)throw Error('new output path required');
const base=5,fee=1;
const consumers=[['uses',[0,1]],['ignores',[0,0]],['inverts',[1,0]]].map(([id,actions])=>({
  id,actions,gross:actions.reduce((sum,a,state)=>sum+5*Number(a===state),0),
  netGain:actions.reduce((sum,a,state)=>sum+5*Number(a===state),0)-fee-base,
}));
const delay=[0,.25,.5,1].map(flip=>({flip,rows:[0,1].flatMap(signal=>[0,1].map(target=>({
  signal,target,p:.5*(signal===target?1-flip:flip),rewards:[Number(target===0)*10,Number(target===1)*10],
}))),optimalGain:10*Math.max(flip,1-flip)-fee-base,staleGain:10*(1-flip)-fee-base}));
const nuisanceRows=Array.from({length:16},(_,i)=>({target:i%2,nuisance:Math.floor(i/2),p:1/16}));
const schedules=[];
for(let mask=0;mask<16;mask++){
 const actions=Array.from({length:4},(_,i)=>(mask>>i)&1);if(actions.reduce((s,a)=>s+a,0)!==2)continue;
 let remainingOne=2;
 const conditional=actions.map((a,t)=>{const muOne=remainingOne/(4-t);remainingOne-=a;return [1-muOne,muOne];});
 const means=[0,1].map(a=>actions.reduce((s,x,t)=>s+Number(a===x)*Number(t<2),0)/2);
 schedules.push({actions,conditional,difference:means[1]-means[0]});
}
let precision=1,weightedMean=100;const checkpoints=[];
for(let step=1;step<=1000;step++){
 precision=.9*precision+1+.1;weightedMean=.9*weightedMean+10;
 if([1,10,100,1000].includes(step))checkpoints.push({step,precision,mean:weightedMean/precision});
}
const data={version:'information-value-review.v1',classification:'synthetic exhaustive counterexamples; no production reward claim',
  productionChanged:false,fullProcessAdvantage:null,promotionAuthorized:false,
  signal:{prior:[.5,.5],reward:10,queryCost:fee,baselineAction:0,consumers,
    potentialGain:4,perfectRealizedUtilityVariance:0,nuisanceRows,nuisanceEntropyBits:3,nuisanceGain:-1},
  delay,
  allocation:{potentialOutcomes:[[1,1],[1,1],[0,0],[0,0]],quota:[2,2],schedules,
    sequentialDifference:1,meanRandomizedDifference:schedules.reduce((s,x)=>s+x.difference,0)/schedules.length,
    conditionalSupportComplete:false,marginalProbability:.5},
  transport:{past:[...Array(8).fill([1,0]),...Array(2).fill([0,1])],futureA:Array(6).fill([1,0]),futureB:Array(6).fill([0,1]),
    historicalBest:0,futureBest:[0,1],historicalChoiceFutureGains:[1,-1],futureWinnerIdentifiable:false},
  units:{before:{baseline:-5,candidate:-1},after:{baseline:5,candidate:9},gain:4,ratios:[.2,1.8]},
  temperedPrior:{priorMean:100,priorPrecision:1,noiseVariance:1,feature:1,rewardMean:0,discount:.9,checkpoints,
    limitingMean:100/11,interpretation:'expected scalar generalized posterior mean; not a performance replication'},
};
fs.writeFileSync(output,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,counterexampleGroups:6}));
