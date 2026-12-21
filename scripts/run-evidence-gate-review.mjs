import fs from 'node:fs';import assert from 'node:assert/strict';
// Independent finite mechanism diagnostics. No production planner, learner or evaluator imports.
const output=process.argv[2];assert.ok(output&&!fs.existsSync(output));const results=[];
const close=(a,b)=>assert.ok(Math.abs(a-b)<=1e-12,`${a} != ${b}`);
function check(name,fn){try{results.push({name,passed:true,values:fn()});}catch(e){results.push({name,passed:false,error:e.stack});}}
check('zero observed failures do not certify a five-percent population bound',()=>{
 const alpha=.05,n=16,target=.05,upper=1-alpha**(1/n),zeroFailuresAtBoundary=(1-target)**n;
 // Exact one-sided fixed-candidate binomial bound at zero failures, not FGSE's KL implementation.
 close((1-upper)**n,alpha);assert.ok(upper>.17&&upper<.18);assert.ok(zeroFailuresAtBoundary>.44);
 const required=Math.ceil(Math.log(alpha)/Math.log(1-target));assert.equal(required,59);assert.ok((1-target)**required<=alpha&&(1-target)**(required-1)>alpha);
 const candidates=100,simultaneousUpper=1-(alpha/candidates)**(1/n);assert.ok(simultaneousUpper>upper);
 return {n,failures:0,alpha,target,upper,zeroFailuresAtBoundary,required,candidates,simultaneousUpper,empiricalPass:true,confidencePass:false};
});
check('adaptive reuse of the final probe labels makes a perfect gate meaningless',()=>{
 const size=4,count=2**size,candidates=Array.from({length:count},(_,mask)=>Array.from({length:size},(_,i)=>(mask>>i)&1));
 const accuracy=(a,b)=>a.reduce((n,x,i)=>n+Number(x===b[i]),0)/size;let train=0,fresh=0;
 for(const labels of candidates){const selected=candidates.reduce((a,b)=>accuracy(b,labels)>accuracy(a,labels)?b:a);train+=accuracy(selected,labels)/count;for(const future of candidates)fresh+=accuracy(selected,future)/(count*count);}
 close(train,1);close(fresh,.5);return {probeBits:size,candidates:count,reusedProbeAccuracy:train,freshIndependentAccuracy:fresh,fixedCandidatePerfectFitProbability:1/count};
});
check('repeated correlated probes cannot be counted as independent evidence',()=>{
 const n=16,alpha=.05,p=.5,radius=Math.sqrt(Math.log(2/alpha)/(2*n));let actualCoverage=0;
 // Exactly two equally likely worlds: every probe repeats the same cached Bernoulli outcome.
 for(const sharedOutcome of [0,1])actualCoverage+=Number(Math.abs(sharedOutcome-p)<=radius)/2;
 assert.equal(actualCoverage,0);assert.ok(radius<.5);
 return {n,nominalCoverage:1-alpha,independentSampleRadius:radius,actualCoverage,correlatedAllOneProbability:.5,independentAllOneProbability:2**(-n),uniqueEvidenceBits:1};
});
check('matching physical observations cannot identify a changed hidden goal',()=>{
 const worlds=[{goal:0,observation:'tool-completed'},{goal:1,observation:'tool-completed'}],queryCost=.1;
 assert.equal(new Set(worlds.map(w=>w.observation)).size,1);
 const noQuery=Math.max(...[0,1].map(action=>worlds.reduce((v,w)=>v+Number(action===w.goal)/2,0))),repeatedRead=noQuery-queryCost;
 const authoritativeGoalQuery=worlds.reduce((v,w)=>v+Number(w.goal===w.goal)/2,0)-queryCost;
 close(noQuery,.5);close(repeatedRead,.4);close(authoritativeGoalQuery,.9);
 return {worlds:worlds.length,observableStates:1,noQuery,repeatedRead,authoritativeGoalQuery,readInformationValue:0,unit:'synthetic-utility',effectCompletionIsGoalEvidence:false};
});
check('total reward retention and attention savings do not establish net learning value',()=>{
 const noAsk=.5,unrestricted=.8,budgeted=.7,totalRetention=budgeted/unrestricted,elicitationGainRetention=(budgeted-noAsk)/(unrestricted-noAsk);
 close(totalRetention,.875);close(elicitationGainRetention,2/3);assert.ok(totalRetention>elicitationGainRetention);
 const attentionBefore=1,attentionAfter=.8,extraReviewCost=.3,netIncrement=attentionBefore-attentionAfter-extraReviewCost;close(netIncrement,-.1);
 return {noAsk,unrestricted,budgeted,totalRetention,elicitationGainRetention,attentionBefore,attentionAfter,extraReviewCost,netIncrement,unit:'explicitly-converted-synthetic-utility',paperCostsConverted:false};
});
check('better Brier prediction can leave the chosen action unchanged and reduce net value',()=>{
 const truth=.7,oldPrediction=.6,newPrediction=.7,cost=.02,action=p=>Number(p>.5),brier=p=>truth*(1-p)**2+(1-truth)*p**2;
 const reward=a=>a===1?truth:1-truth,oldAction=action(oldPrediction),newAction=action(newPrediction),oldBrier=brier(oldPrediction),newBrier=brier(newPrediction);
 assert.equal(oldAction,newAction);close(oldBrier,.22);close(newBrier,.21);
 const before=reward(oldAction),after=reward(newAction)-cost;close(after-before,-.02);
 return {truth,oldPrediction,newPrediction,oldAction,newAction,oldBrier,newBrier,cost,before,after,netIncrement:after-before,unit:'synthetic-utility'};
});
const report={version:'evidence-gate-review.v1',kind:'independent-finite-mechanism-diagnostics',results,passed:results.every(x=>x.passed),paperReproduction:false,productionImprovementEstablished:false,llmCalls:0,businessActions:0};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:results.length,passed:report.passed,productionImprovementEstablished:false}));if(!report.passed)process.exitCode=1;
