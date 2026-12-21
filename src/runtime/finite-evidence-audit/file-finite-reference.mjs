// Independent complete-trajectory scorer. No production model, POMDP update,
// planner, verifier, or projected model values are imported. Two stages are
// evaluated explicitly; the second policy is a one-stage observable decision.
import {independentActionLaw} from './file-action-audit.mjs';
// A binary64 input has at most 1074 fractional binary places. Hex digits
// preserve it exactly. The decimal expansion below gives Number's parser
// enough digits to distinguish a binary64 midpoint from a nearby ratio of
// two sums of products (denominator under 2^2160), including subnormals.
const hexUnits = x => {
 const [whole, fraction = ''] = x.toString(16).split('.');
 return BigInt('0x' + whole + fraction.padEnd(269, '0'));
};
const decimalUnit = 10n ** 1100n;
export function referenceRetrieved(world, context, mode, events, feedback = []) {
 const initial = world.models.map(m => m.prior);
 const eligible = events.filter(e => e.context === context && e.query.label !== null && e.goal.outcome !== null &&
   (!['static','frozen'].includes(mode) || e.phase === 'train'));
 for (const e of eligible.reverse()) {
  if (mode === 'reset') break;
  const y = mode === 'shuffled' && e.phase === 'eval' ? feedback.find(f => f.targetDecisionId === e.targetDecisionId)?.label : e.goal.outcome;
  if (typeof y !== 'boolean') continue;
  const q = world.scopes.indexOf(e.query.scope), a = world.scopes.indexOf(e.goal.scope);
  const mass = world.models.map(m => m.prior * m.contexts[context].filter(r => r.query[q] === e.query.label && r.goal[a] === y).reduce((n,r) => n + r.probability, 0));
  const total = mass.reduce((a,b) => a+b, 0);
  return { id: e.id, weights: mass.map(n => n / total) };
 }
 return { id: null, weights: initial };
}
export function referenceMarginals(world, weights, context, part, queryIndex = -1, label = null) {
 const totals = [0n, 0n]; let all = 0n;
 for (const [i, m] of world.models.entries()) {
  if (!weights[i]) continue;
  for (const r of m.contexts[context]) {
   if (queryIndex >= 0 && r.query[queryIndex] !== label) continue;
   const p = hexUnits(weights[i]) * hexUnits(r.probability);
   all += p;
   r[part].forEach((bit, j) => { if (bit) totals[j] += p; });
  }
 }
 return Object.fromEntries(world.scopes.map((s, i) => [s, Number(String(totals[i] * decimalUnit / all) + 'e-1100')]));
}
export function referenceFinitePlan(world,input,mode='full',options={}){
 if(options.phase==='train')mode='full';
 const scopes=world.scopes,models=world.models,prior=mode==='reset'?models.map(m=>m.prior):options.weights??models.map(m=>m.prior),zero=()=>models.map(()=>0),sum=(w,v)=>w.reduce((n,p,i)=>n+p*v[i],0),extra=input.additionalCostPerPair;
 const processCost=(index,key)=>input.processCosts?.[index][key]??0;
 const shuffledLabels=context=>{const bank=(options.history??[]).filter(e=>e.context===context&&typeof e.goal.outcome==='boolean');if(!bank.length)return [{label:null,p:1}];
  const grid=281474976710656n,n=BigInt(bank.length),ceil=x=>(x+n-1n)/n;let positive=0n;bank.forEach((e,i)=>{if(e.goal.outcome)positive+=ceil(BigInt(i+1)*grid)-ceil(BigInt(i)*grid);});
  return [{label:false,p:Number(grid-positive)/Number(grid)},{label:true,p:Number(positive)/Number(grid)}].filter(x=>x.p>0);};
 const ids=budget=>['none',...(budget>0&&mode!=='static'?scopes.map(s=>'inspect:'+s):[])],qi=k=>k==='none'?-1:scopes.indexOf(k.slice(8));
 const mask=(r,k,label,scope,outcome)=>(k<0||r.query[k]===label)&&(scope===undefined||r.goal[scope]===outcome);
 function posterior(weights,context,k,label,scope,outcome){const v=models.map((m,i)=>weights[i]*m.contexts[context].filter(r=>mask(r,k,label,scope,outcome)).reduce((n,r)=>n+r.probability,0)),mass=v.reduce((a,b)=>a+b,0);if(mass===0)return null;return v.map(x=>x/mass);}
 function action(weights,context,k,label){
  const z=posterior(weights,context,k,label);if(!z)return independentActionLaw(scopes,scopes[0]).probabilities;
  if(world.version!=='file-finite-evidence-world.v1'){
   const p=referenceMarginals(world,weights,context,'goal',k,label);
   return independentActionLaw(scopes,mode!=='static'&&p[scopes[1]]>p[scopes[0]]?scopes[1]:scopes[0]).probabilities;
  }
  const forecasts=scopes.map((_,s)=>models.reduce((n,m,i)=>{
   if(!weights[i])return n;const rows=m.contexts[context].filter(r=>mask(r,k,label)),den=rows.reduce((a,r)=>a+r.probability,0);return n+(den?z[i]*rows.reduce((a,r)=>a+r.probability*Number(r.goal[s]),0)/den:0);
  },0));const best=mode==='static'?0:forecasts[1]>forecasts[0]?1:0;return independentActionLaw(scopes,scopes[best]).probabilities;
 }
 function leaf(weights,context,budget,credits,index=0){
  const choices={};for(const key of ids(budget)){
   const k=qi(key),queryCost=k<0?0:.4;if(credits+1e-12<2.9+extra+queryCost)continue;const values=zero(),goals=zero(),costs=zero(),queries=zero(),processCosts=zero();
   for(let i=0;i<models.length;i++)if(weights[i])for(const row of models[i].contexts[context]){
    const law=action(weights,context,k,k<0?null:row.query[k]);
    for(let a=0;a<2;a++){const mass=row.probability*law[scopes[a]],y=Number(row.goal[a]),cost=2.9+extra+queryCost-.5*y,process=processCost(index,key);values[i]+=mass*(10*y-cost-process);goals[i]+=mass*y;costs[i]+=mass*cost;processCosts[i]+=mass*process;queries[i]+=mass*Number(k>=0);}
   }
   choices[key]={values,goals,costs,queries,...(input.processCosts?{processCosts}:{}),value:sum(weights,values)};
  }
  const keys=Object.keys(choices);if(!keys.length)return null;const selected=keys.reduce((a,b)=>choices[b].value>choices[a].value+1e-12?b:a);return {selected,choices};
 }
 if(input.contexts.length===1)return leaf(prior,input.contexts[0],input.queryBudget,input.creditBudget);
 const choices={},[first,next]=input.contexts;
 for(const key of ids(input.queryBudget)){
  const k=qi(key),queryCost=k<0?0:.4;if(input.creditBudget+1e-12<2.9+extra+queryCost)continue;const values=zero(),goals=zero(),costs=zero(),queries=zero(),processCosts=zero();let feasible=true;
  for(let i=0;i<models.length;i++)if(prior[i])for(const row of models[i].contexts[first]){
   const label=k<0?null:row.query[k],law=action(prior,first,k,label);
   for(let a=0;a<2;a++){
    const y=Number(row.goal[a]),firstCost=2.9+extra+queryCost-.5*y;
    for(const feedback of mode==='shuffled'?shuffledLabels(first):[{label:row.goal[a],p:1}]){
    const weight=row.probability*law[scopes[a]]*feedback.p;
    let updated=['full','shuffled'].includes(mode)?posterior(prior,first,k,label,feedback.label===null?undefined:a,feedback.label):prior;
    const temporal=world.temporal,h=temporal?.redrawProbability??0;
    const transitionModel=world.transition;
    if((transitionModel??temporal)?.estimator==='last-pair'){
     const virtual={id:'projected',targetDecisionId:'projected',context:first,phase:options.phase??'eval',query:{scope:k<0?null:scopes[k],label},goal:{scope:scopes[a],outcome:row.goal[a]}};
     updated=referenceRetrieved(world,next,mode,[...(options.history??[]),virtual],[...(options.feedback??[]),{targetDecisionId:'projected',label:feedback.label}]).weights;
    }else if(updated&&transitionModel&&['full','shuffled'].includes(mode)){
     const kernel=transitionModel.estimator==='reference'?transitionModel.referenceMatrix:transitionModel.matrix;
     const nextPrior=zero();
     for(let m=0;m<models.length;m++)for(let j=0;j<models.length;j++)nextPrior[j]+=updated[m]*kernel[m][j];
     updated=nextPrior;
    }else if(updated&&temporal?.estimator==='filtered'&&['full','shuffled'].includes(mode))
     updated=updated.map((v,j)=>(1-h)*v+h*(temporal.redrawWeights?.[j]??models[j].prior));
    if(!updated){feasible=false;continue;}const tail=leaf(updated,next,input.queryBudget-Number(k>=0),input.creditBudget-firstCost,1);if(!tail){feasible=false;continue;}
    // This is the same learned policy for every true model; the scorer now
    // integrates fresh outcomes of the ACTUAL model i, not its mixture mean.
    const nextKey=tail.selected,nextQ=qi(nextKey);let futureGoal=0,futureCost=0;
    for(let j=0;j<models.length;j++){
     const transition=transitionModel?transitionModel.matrix[i][j]:Number(i===j)*(1-h)+h*(temporal?.redrawWeights?.[j]??models[j].prior);
     if(!transition)continue;
     for(const future of models[j].contexts[next]){
      const futureLaw=action(updated,next,nextQ,nextQ<0?null:future.query[nextQ]);
      for(let b=0;b<2;b++){const mass=transition*future.probability*futureLaw[scopes[b]],good=Number(future.goal[b]);futureGoal+=mass*good;futureCost+=mass*(2.9+extra+(nextQ<0?0:.4)-.5*good);}
     }
    }
    const totalGoal=y+futureGoal,totalCost=firstCost+futureCost;
    const process=processCost(0,key)+processCost(1,nextKey);processCosts[i]+=weight*process;
    goals[i]+=weight*totalGoal;costs[i]+=weight*totalCost;queries[i]+=weight*(Number(k>=0)+Number(nextQ>=0));values[i]+=weight*(10*totalGoal-totalCost-process);
    }
   }
  }
  if(feasible)choices[key]={values,goals,costs,queries,...(input.processCosts?{processCosts}:{}),value:sum(prior,values)};
 }
 const keys=Object.keys(choices);if(!keys.length)return null;const selected=keys.reduce((a,b)=>choices[b].value>choices[a].value+1e-12?b:a);return {selected,choices};
}
