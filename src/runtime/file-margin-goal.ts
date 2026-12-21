import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {fileActionDistribution} from './file-action-sampling.js';
import {acceptsFileConfiguration,FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT,
  type FileChangeRecord,type FileLearningMode} from './file-change-contract.js';
import {marginModel} from './file-margin-values.js';

const rules=['margin-probe.v1','margin-horizon.v1','margin-binary.v1','margin-first.v1','margin-response.v1','margin-immediate.v1'] as const;
export type MarginRule=typeof rules[number];
export function isMarginRule(rule:unknown):rule is MarginRule {
  return rules.some(x=>x===rule);
}
export function marginVersion(rule:unknown){
  return isMarginRule(rule)?'/margin-model.'+marginModel.digest:'';
}

const emissions=marginModel.counts.map(row=>{
  const total=row.reduce<number>((a,b)=>a+b,0);
  return row.map(n=>n/total);
});
const binaryEmissions=emissions.map(([a,b,c,d])=>[a+b,c+d]);
const p=(z:number)=>binaryEmissions[0][0]*(1-z)+binaryEmissions[1][0]*z;
const price=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
const prefer=(x:number,y:number)=>Number(p(y)>p(x)+1e-12);
const action0=['s0','s1'].map(s=>fileActionDistribution(['s0','s1'],s).probabilities.s0);

function outcomes(z:number,binary=false){
  const [lo,hi]=binary?binaryEmissions:emissions;
  return lo.map((a,i)=>{
    const high=z*hi[i],mass=high+(1-z)*a;
    return {mass,posterior:high/mass};
  });
}

// A schema error is a factual miss, not a measurement of response time.
// Read only the authorized label. The unselected inventory is never a feature.
function measure(bytes:string){
  let v;
  try {v=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));} catch{return;}
  if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.value!=='number'||!Number.isFinite(v.value)||v.value<0)return;
  const zero=Buffer.from(JSON.stringify({...v,value:0})).toString('base64');
  if(!acceptsFileConfiguration(zero))return;
  return v.value as number;
}

export function marginForecast(scopes:readonly string[],prefix:readonly FileChangeRecord[],
    rule:MarginRule,masked:boolean,mode:FileLearningMode){
  const binary=rule==='margin-binary.v1',table=binary?binaryEmissions:emissions;
  const counts=scopes.map(()=>table[0].map(()=>0)),sources:string[]=[];
  for(const r of prefix){
    if(mode==='reset'||mode==='frozen'&&r.task.phase==='eval')continue;
    const v=r.verdict,o=r.observation;
    if(!r.applied||!v||!o||o.at>r.task.deadlineAt)continue;
    const chosen=r.decision.chosenModel,read=r.information?.observation;
    function add(scope:string,bytes:string,id:string){
      const ms=measure(bytes);
      if(ms===undefined)return;
      let j=scopes.indexOf(scope);
      if(j<0)throw Error('unknown measurement scope');
      if(mode==='shuffled'&&r.task.phase==='eval')j=1-j;
      const k=binary?Number(ms>1000):marginModel.edges.filter(edge=>ms>edge).length;
      counts[j][k]++;sources.push(id);
    }
    const observed=v.conditionalEligible&&typeof v.goalAchieved==='boolean';
    if(!masked&&read&&read.at<=r.task.deadlineAt&&read.bytes===o.files[read.scope]&&
        v.changed[read.scope]&&(!observed||chosen!==read.scope))add(read.scope,read.bytes,read.decisionId);
    if(observed)add(chosen,o.files[chosen],r.decision.id);
  }
  const z=counts.map(row=>{
    const odds=row.reduce((x,n,i)=>x+n*Math.log(table[1][i]/table[0][i]),0);
    return 1/(1+Math.exp(-odds));
  });
  const predictions=Object.fromEntries(scopes.map((s,j)=>[s,p(z[j])]));
  const temporalGoal={version:'margin-goal.v1' as const,modelDigest:marginModel.digest,binary,
    tick:prefix.length,counts,sources,posterior:z,mode,preferred:scopes[prefer(z[0],z[1])]};
  return {predictions,temporalGoal};
}
type Goal=ReturnType<typeof marginForecast>['temporalGoal'];

// One- or two-step expected reward under the actor's information state.
// The world conditions on BOTH measured values even when the control
// actor cannot see one. Future actions expose only the selected file.
function shortValue(x:number,y:number,a:number,b:number,h:number,binary:boolean){
  const prob=action0[prefer(a,b)];
  const hit=(u:number,v:number,i:number,j:number)=>{
    const w=action0[prefer(i,j)];
    return w*p(u)+(1-w)*p(v);
  };
  const now=hit(x,y,a,b);
  if(h===1)return [now];
  const sa=outcomes(a,binary),sb=outcomes(b,binary);
  let later=0;
  for(const [k,{mass,posterior}] of outcomes(x,binary).entries())
    later+=prob*mass*hit(posterior,y,sa[k].posterior,b);
  for(const [k,{mass,posterior}] of outcomes(y,binary).entries())
    later+=(1-prob)*mass*hit(x,posterior,a,sb[k].posterior);
  return [now,later];
}

// Model constants only, no tenant or trajectory data. Bilinear interpolation
// of the no-more-reads greedy value on a bounded 65 by 65 posterior grid.
const N=64,size=N+1;
const grid:Float64Array[]=[new Float64Array(size*size)];
function interpolate(t:Float64Array,x:number,y:number){
  const i=Math.min(N-1,Math.floor(N*x)),j=Math.min(N-1,Math.floor(N*y));
  const u=N*x-i,v=N*y-j,k=i*size+j;
  return (1-u)*((1-v)*t[k]+v*t[k+1])+u*((1-v)*t[k+size]+v*t[k+size+1]);
}
function continuation(h:number){
  while(grid.length<=h){
    const prior=grid.at(-1)!,layer=new Float64Array(size*size);
    for(let i=0;i<=N;i++)for(let j=0;j<=N;j++){
      const x=i/N,y=j/N,w=action0[prefer(x,y)];
      let a=p(x),b=p(y);
      for(const z of outcomes(x))a+=z.mass*interpolate(prior,z.posterior,y);
      for(const z of outcomes(y))b+=z.mass*interpolate(prior,x,z.posterior);
      layer[i*size+j]=w*a+(1-w)*b;
    }
    grid.push(layer);
  }
  return grid[h];
}

export function respondsToMargin(rule:unknown){
  return rule==='margin-response.v1'||rule==='margin-immediate.v1';
}

// The cost of a future purchase is already subtracted in the value
// of each available state. Paid continuations have no remaining quota.
// Integrate a single observed bin if the chosen and inspected files
// agree. Integrate both only on branches that select the other file.
const available:Float64Array[]=[new Float64Array(size*size)];
function responseValues(x:number,y:number,free:Float64Array,paid:Float64Array){
  const w=action0[prefer(x,y)],now=w*p(x)+(1-w)*p(y);
  const xs=outcomes(x),ys=outcomes(y);
  let wait=now,base=now;
  const immediate=[0,0],purchase=[0,0];
  const single0=xs.map(({mass,posterior})=>{
    wait+=w*mass*interpolate(free,posterior,y);
    const tail=interpolate(paid,posterior,y);
    base+=w*mass*tail;
    return tail;
  });
  const single1=ys.map(({mass,posterior})=>{
    wait+=(1-w)*mass*interpolate(free,x,posterior);
    const tail=interpolate(paid,x,posterior);
    base+=(1-w)*mass*tail;
    return tail;
  });
  for(let a=0;a<4;a++)for(let b=0;b<4;b++){
    const m=xs[a].mass*ys[b].mass;
    const hit0=Number(a<2),hit1=Number(b<2);
    const pair=interpolate(paid,xs[a].posterior,ys[b].posterior);
    // Uninspected probability is strictly between zero and one.
    const choose0=action0[1-hit0],choose1=action0[hit1];
    const first=choose0*hit0+(1-choose0)*hit1;
    const second=choose1*hit0+(1-choose1)*hit1;
    immediate[0]+=m*first;
    immediate[1]+=m*second;
    purchase[0]+=m*(first+choose0*single0[a]+(1-choose0)*pair);
    purchase[1]+=m*(second+choose1*pair+(1-choose1)*single1[b]);
  }
  return {now,wait,base,immediate,purchase};
}

function responsePlan(scopes:readonly string[],g:Goal,h:number,rule:MarginRule,masked:boolean){
  const horizon=rule==='margin-immediate.v1'?1:h;
  while(available.length<horizon){
    const n=available.length-1,free=available[n],paid=continuation(n);
    const layer=new Float64Array(size*size);
    for(let i=0;i<size;i++)for(let j=0;j<size;j++){
      const v=responseValues(i/N,j/N,free,paid);
      layer[i*size+j]=Math.max(v.wait,Math.max(...v.purchase)-FILE_INFORMATION_COST/price);
    }
    available.push(layer);
  }
  const [x,y]=g.posterior;
  const v=responseValues(x,y,available[horizon-1],continuation(horizon-1));
  const gain=v.purchase.map(t=>price*(t-v.wait)-FILE_INFORMATION_COST);
  const best=Math.abs(gain[0]-gain[1])<=1e-12?prefer(x,y):Number(gain[1]>gain[0]);
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const selected=keys[gain[best]>1e-12?best+1:0];
  return {selected,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    predictedGain:Object.fromEntries(keys.map((k,i)=>[k,i?gain[i-1]:0])),
    predictions:Object.fromEntries(keys.map((k,i)=>[k,i?v.immediate[i-1]:v.now])),
    plan:{version:rule,modelDigest:marginModel.digest,remainingTasks:h,horizon,...v,
      currentActionLocked:false,consumer:masked?'action-only-feedback.v1':'verified-margin.v1',
      gridIntervals:N,terminal:h===1,returnBoundClaimed:false}};
}

export function planMargin(d:CounterfactualDecisionReceipt,g:Goal,h:number,rule:MarginRule,masked:boolean){
  if(!Number.isSafeInteger(h)||h<1||h>16||g.modelDigest!==marginModel.digest)
    throw Error('invalid margin planning horizon or model');
  if(respondsToMargin(rule))return responsePlan(d.candidates!,g,h,rule,masked);
  const scopes=d.candidates!,keys=['none',...scopes.map(s=>'inspect:'+s)];
  const [x,y]=g.posterior,w=action0[prefer(x,y)];
  const now=w*p(x)+(1-w)*p(y);
  const long=rule==='margin-horizon.v1',horizon=long?h-1:Math.min(2,h-1);
  const byScope=scopes.map((_,j)=>{
    if(!horizon)return [];
    const gain=Array(long?1:horizon).fill(0) as number[];
    const grid=long?continuation(horizon):undefined;
    for(const u of outcomes(x,g.binary))for(const v of outcomes(y,g.binary)){
      const a=u.posterior,b=v.posterior,pa=j===0?x:a,pb=j===1?y:b;
      const weight=u.mass*v.mass*(j===0?1-w:w);
      if(grid)gain[0]+=weight*(interpolate(grid,a,b)-interpolate(grid,pa,pb));
      else{
        const full=shortValue(a,b,a,b,horizon,g.binary);
        const control=shortValue(a,b,pa,pb,horizon,g.binary);
        full.forEach((v,k)=>gain[k]+=weight*(v-control[k]));
      }
    }
    return gain;
  });
  const costs=byScope.map(steps=>price*steps.reduce((a,b)=>a+b,0)-FILE_INFORMATION_COST);
  const first=rule==='margin-first.v1';
  const best=first?1-prefer(x,y):Number(costs[1]>costs[0]+1e-12);
  const buy=first?g.tick===8&&h>1:costs[best]>1e-12;
  const selected=keys[buy?best+1:0];
  return {selected,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    predictedGain:Object.fromEntries(keys.map((k,i)=>[k,i?costs[i-1]:0])),
    predictions:Object.fromEntries(keys.map(k=>[k,now])),
    plan:{version:rule,modelDigest:marginModel.digest,remainingTasks:h,horizon,byScope,
      currentActionLocked:true,consumer:masked?'action-only-feedback.v1':'verified-margin.v1',
      gridIntervals:long?N:null,terminal:h===1,returnBoundClaimed:false}};
}
