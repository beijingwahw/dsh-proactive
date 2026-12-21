// The estimator only receives verified behavior disclosures and frozen plans.
// No counterfactual trajectory or uninspected file label is an input.
import { importanceWeights } from '../../../../src/core/off-policy-evaluation.ts';
import { InspectionTrial } from '../../../../src/runtime/file-inspection-regret-trial.ts';
import { FILE_ACTION_GRID as G } from '../../../../src/runtime/file-action-sampling.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const sum=xs=>xs.reduce((a,b)=>a+b,0);
const range=xs=>Math.max(...xs)-Math.min(...xs);
const worlds=[[0,0],[0,1],[1,0],[1,1]];
const low=Math.floor(G/20), high=Math.floor(19*G/20);
function hitMap(a,u){
  return worlds.map(z=>{
    const first=a%2;
    const cutoff=a>=2&&!z[first]?low:high;
    return z[first^Number(u>=cutoff)];
  }).join('');
}
function checkLaw(law,n){
  if(!Array.isArray(law)||law.length!==n||
     !Array.from(law).every(x=>typeof x==='number'&&x>=0&&Number.isSafeInteger(x*G))||sum(law)!==1)
    throw Error('unknown or invalid probability');
}

export function contrast({key,menu,lottery,facts}) {
  const {table,direct,envelope:{probabilities:pi}}=menu;
  const {choice,probabilities:mu}=lottery;
  const n=table.length;
  checkLaw(pi,n);
  checkLaw(mu,n);
  const base=table.map((_,i)=>Number(i===direct));
  checkLaw(base,n);
  const diff=pi.map((x,i)=>x-base[i]);
  const support=mu.map((_,i)=>i).filter(i=>mu[i]>0);
  if(!support.includes(choice)||!mu.every((x,i)=>x===(pi[i]+base[i])/2))
    throw Error('unsupported or unregistered design');
  const read=i=>Number(table[i].actions.some(a=>a>=2));
  const cost=-.4*sum(support.map(i=>diff[i]*read(i)));
  const terms=support.map(()=>[]);
  let lower=cost, upper=cost, estimate=cost;
  for(const [j,{draw,hit,inspected,chosen}] of facts.entries()){
    const first=table[choice].actions[j]%2;
    const observed=worlds.map((_,z)=>z).filter(z=>Boolean(worlds[z][chosen])===hit&&
      (inspected===null||Boolean(worlds[z][first])===inspected));
    assert.ok(observed.length);
    // Pool probability by identical success functions, even across
    // distinct vectors. The read cost is integrated exactly above.
    const maps=support.map(i=>hitMap(table[i].actions[j],draw));
    const effects=observed.map(z=>10.5*sum(support.map((i,r)=>diff[i]*Number(maps[r][z]))));
    lower+=Math.min(...effects);
    upper+=Math.max(...effects);
    for(const [r,m] of maps.entries()){
      const same=support.filter((_,k)=>maps[k]===m);
      const w=10.5*sum(same.map(i=>diff[i]))/sum(same.map(i=>mu[i]));
      if(support[r]===choice)estimate+=w*(Number(hit)-.5);
      terms[r].push(Array.from(m,x=>w*(Number(x)-.5)));
    }
  }
  // Conditional on a fixed archive, bound the oscillation over the
  // exogenous assignment coin, maximizing over all unseen worlds.
  let span=0;
  for(const a of terms)for(const b of terms)
    span=Math.max(span,sum(a.map((values,j)=>Math.max(...values.map((x,z)=>x-b[j][z])))));
  const reward=10.5*sum(facts.map(x=>Number(x.hit)))-2.2*facts.length-.4*read(choice);
  assert.ok(reward>=-2.2*facts.length-.4 && reward<=8.3*facts.length+1e-10);
  return {key,estimate,span,lower,upper,choice,reward,pi,mu,base};
}

export function evaluate(logs,essFloor=64){
  const rows=logs.map(contrast);
  assert.equal(new Set(rows.map(x=>x.key)).size,rows.length);
  const numActions=rows[0].mu.length;
  const policy=k=>({numActions,prob:(s,a)=>rows[s][k][a]});
  const episodes=rows.map((r,s)=>({states:[s,rows.length],actions:[r.choice],rewards:[r.reward]}));
  const diagnostics={};
  for(const name of ['pi','base']){
    const weights=importanceWeights(episodes,policy(name),policy('mu')).map(x=>x.trajectory);
    const ess=sum(weights)**2/(sum(weights.map(x=>x*x))||1);
    diagnostics[name]={ess,maximum:Math.max(...weights),weight:sum(weights)};
    if(ess<essFloor||diagnostics[name].maximum>2)
      return {identified:false,reason:'insufficient overlap',diagnostics};
  }
  const total=k=>sum(rows.map(x=>x[k]));
  const estimate=total('estimate');
  const radius=Math.sqrt(.5*Math.log(40)*sum(rows.map(x=>x.span**2)));
  const feasible=[total('lower'),total('upper')];
  const interval=[Math.max(estimate-radius,feasible[0]),Math.min(estimate+radius,feasible[1])];
  const nonempty=interval[0]<=interval[1]+1e-9;
  if(!nonempty)return {identified:false,reason:'empty intersection',diagnostics};
  return {identified:true,diagnostics,estimate,radius,feasible,interval,
    rows:rows.map(({pi,mu,base,...r})=>r)};
}

function main(){
  const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url)));
  const {tapes}=read('protocol'),prior=read('prior');
  const rows=[];
  for(let k=0;k<4;k++){
    const t=JSON.parse(gunzipSync(readFileSync(new URL('traces/'+k+'-behavior.json.gz',import.meta.url))));
    assert.equal(t.cfg.mode,'behavior');
    assert.equal(t.panel,k);
    const model=new InspectionTrial(prior,'behavior',t.cfg.streams.length);
    for(const [i,day] of t.days.entries()){
      const {plan,key}=JSON.parse(day.admission);
      assert.deepEqual(model.plan(plan.orders,tapes[k][i]),plan);
      const facts=day.windows.map(w=>w.fact);
      assert.deepEqual(model.settle(facts),day.state);
      if(i>=48)rows.push({key,menu:plan.menu,lottery:plan.lottery,facts});
    }
  }
  assert.equal(rows.length,192);
  const result=evaluate(rows);
  if(process.argv[2]==='--record')writeFileSync(new URL('contrast.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
  else assert.deepEqual(result,read('contrast'));
  const {rows:detail,...summary}=result;
  console.log(summary);
}
if(import.meta.main)main();
