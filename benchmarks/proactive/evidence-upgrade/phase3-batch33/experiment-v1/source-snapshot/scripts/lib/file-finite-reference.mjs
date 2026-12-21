// Independent complete-trajectory scorer. No production model, POMDP update,
// planner, verifier, or projected model values are imported. Two stages are
// evaluated explicitly; the second policy is a one-stage observable decision.
import {independentActionLaw} from './file-action-audit.mjs';
export function referenceFinitePlan(world,input,mode='full',options={}){
 if(options.phase==='train')mode='full';
 const scopes=world.scopes,models=world.models,prior=mode==='reset'?models.map(m=>m.prior):options.weights??models.map(m=>m.prior),zero=()=>models.map(()=>0),sum=(w,v)=>w.reduce((n,p,i)=>n+p*v[i],0),extra=input.additionalCostPerPair;
 const shuffledLabels=context=>{const bank=(options.history??[]).filter(e=>e.context===context&&typeof e.goal.outcome==='boolean');if(!bank.length)return [{label:null,p:1}];
  const grid=281474976710656n,n=BigInt(bank.length),ceil=x=>(x+n-1n)/n;let positive=0n;bank.forEach((e,i)=>{if(e.goal.outcome)positive+=ceil(BigInt(i+1)*grid)-ceil(BigInt(i)*grid);});
  return [{label:false,p:Number(grid-positive)/Number(grid)},{label:true,p:Number(positive)/Number(grid)}].filter(x=>x.p>0);};
 const ids=budget=>['none',...(budget>0&&mode!=='static'?scopes.map(s=>'inspect:'+s):[])],qi=k=>k==='none'?-1:scopes.indexOf(k.slice(8));
 const mask=(r,k,label,scope,outcome)=>(k<0||r.query[k]===label)&&(scope===undefined||r.goal[scope]===outcome);
 function posterior(weights,context,k,label,scope,outcome){const v=models.map((m,i)=>weights[i]*m.contexts[context].filter(r=>mask(r,k,label,scope,outcome)).reduce((n,r)=>n+r.probability,0)),mass=v.reduce((a,b)=>a+b,0);if(mass===0)return null;return v.map(x=>x/mass);}
 function action(weights,context,k,label){
  const z=posterior(weights,context,k,label);if(!z)return independentActionLaw(scopes,scopes[0]).probabilities;
  const forecasts=scopes.map((_,s)=>models.reduce((n,m,i)=>{
   if(!weights[i])return n;const rows=m.contexts[context].filter(r=>mask(r,k,label)),den=rows.reduce((a,r)=>a+r.probability,0);return n+(den?z[i]*rows.reduce((a,r)=>a+r.probability*Number(r.goal[s]),0)/den:0);
  },0));const best=mode==='static'?0:forecasts[1]>forecasts[0]?1:0;return independentActionLaw(scopes,scopes[best]).probabilities;
 }
 function leaf(weights,context,budget,credits){
  const choices={};for(const key of ids(budget)){
   const k=qi(key),queryCost=k<0?0:.4;if(credits+1e-12<2.9+extra+queryCost)continue;const values=zero(),goals=zero(),costs=zero(),queries=zero();
   for(let i=0;i<models.length;i++)if(weights[i])for(const row of models[i].contexts[context]){
    const law=action(weights,context,k,k<0?null:row.query[k]);
    for(let a=0;a<2;a++){const mass=row.probability*law[scopes[a]],y=Number(row.goal[a]),cost=2.9+extra+queryCost-.5*y;values[i]+=mass*(10*y-cost);goals[i]+=mass*y;costs[i]+=mass*cost;queries[i]+=mass*Number(k>=0);}
   }
   choices[key]={values,goals,costs,queries,value:sum(weights,values)};
  }
  const keys=Object.keys(choices);if(!keys.length)return null;const selected=keys.reduce((a,b)=>choices[b].value>choices[a].value+1e-12?b:a);return {selected,choices};
 }
 if(input.contexts.length===1)return leaf(prior,input.contexts[0],input.queryBudget,input.creditBudget);
 const choices={},[first,next]=input.contexts;
 for(const key of ids(input.queryBudget)){
  const k=qi(key),queryCost=k<0?0:.4;if(input.creditBudget+1e-12<2.9+extra+queryCost)continue;const values=zero(),goals=zero(),costs=zero(),queries=zero();let feasible=true;
  for(let i=0;i<models.length;i++)if(prior[i])for(const row of models[i].contexts[first]){
   const label=k<0?null:row.query[k],law=action(prior,first,k,label);
   for(let a=0;a<2;a++){
    const y=Number(row.goal[a]),firstCost=2.9+extra+queryCost-.5*y;
    for(const feedback of mode==='shuffled'?shuffledLabels(first):[{label:row.goal[a],p:1}]){
    const weight=row.probability*law[scopes[a]]*feedback.p,updated=['full','shuffled'].includes(mode)?posterior(prior,first,k,label,feedback.label===null?undefined:a,feedback.label):prior;
    if(!updated){feasible=false;continue;}const tail=leaf(updated,next,input.queryBudget-Number(k>=0),input.creditBudget-firstCost);if(!tail){feasible=false;continue;}
    // This is the same learned policy for every true model; the scorer now
    // integrates fresh outcomes of the ACTUAL model i, not its mixture mean.
    const nextKey=tail.selected,nextQ=qi(nextKey);let futureGoal=0,futureCost=0;
    for(const future of models[i].contexts[next]){
     const futureLaw=action(updated,next,nextQ,nextQ<0?null:future.query[nextQ]);
     for(let b=0;b<2;b++){const mass=future.probability*futureLaw[scopes[b]],good=Number(future.goal[b]);futureGoal+=mass*good;futureCost+=mass*(2.9+extra+(nextQ<0?0:.4)-.5*good);}
    }
    const totalGoal=y+futureGoal,totalCost=firstCost+futureCost;
    goals[i]+=weight*totalGoal;costs[i]+=weight*totalCost;queries[i]+=weight*(Number(k>=0)+Number(nextQ>=0));values[i]+=weight*(10*totalGoal-totalCost);
    }
   }
  }
  if(feasible)choices[key]={values,goals,costs,queries,value:sum(prior,values)};
 }
 const keys=Object.keys(choices);if(!keys.length)return null;const selected=keys.reduce((a,b)=>choices[b].value>choices[a].value+1e-12?b:a);return {selected,choices};
}
