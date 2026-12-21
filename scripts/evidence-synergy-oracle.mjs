import assert from 'node:assert/strict';
import {independentActionLaw} from './lib/file-action-audit.mjs';

// Reconstruct the discrete experiment log from accepted evidence only.
function readSlot(scopes,masks){
  const [x,y]=scopes.map(s=>masks[s]);
  const pairs=[...x].flatMap((v,i)=>i<2&&v!=='?'&&y[i]!=='?'?[{i,equal:v===y[i]}]:[]);
  assert.ok(pairs.length<=1);
  return pairs[0];
}
export function auditSynergy(scopes,groups){
  const [x,y]=scopes.map(s=>groups[s]);
  assert.equal(x.length,y.length);
  const history=x.map((word,g)=>{
    const peer=y[g], observed=readSlot(scopes,{[scopes[0]]:word,[scopes[1]]:peer});
    if(!observed||word[2]==='?'&&peer[2]==='?')return '-';
    assert.ok(word[2]==='?'||peer[2]==='?');
    const positive=word[2]==='1'||peer[2]==='0';
    return String(2*observed.i+Number(positive===observed.equal));
  }).join('');
  return {version:'delayed-parity.v1',history};
}

// Separate likelihood experiments for each lag and each hazard. Propagate
// the two hidden signs with a 2x2 matrix, then average model predictions.
const memo=new Map();
function predict(history,slot){
  const key=history+'/'+slot;
  if(memo.has(key))return memo.get(key);
  const nullMass=8n*64n**BigInt(history.length);
  let mass=nullMass,joint=8n*nullMass;
  for(const source of [0,1])for(const h of [0n,1n]){
    let weights=[1n,1n];
    for(const symbol of history){
      const observed=Number(symbol)-2*source;
      weights=[0,1].map(next=>weights.reduce((sum,m,s)=>
        sum+m*(s===next?8n-h:h)*(observed===s?15n:observed===1-s?1n:8n),0n));
    }
    weights.forEach((m,s)=>{
      mass+=m;
      joint+=m*(slot!==source?8n:s?1n:15n);
    });
  }
  const p=Number((joint*100000000000000n+8n*mass)/(16n*mass))/1e14;
  if(memo.size>40000)memo.clear();
  memo.set(key,p);
  return p;
}
export function auditForecast(scopes,profile,masks){
  const [a,b]=scopes;
  const target=masks[a].length===2, seen=target&&readSlot(scopes,masks);
  const same=seen?predict(profile.history,seen.i):.5;
  return {validity:{[a]:seen&&!seen.equal?same:1-same,[b]:seen&&!seen.equal?1-same:same},both:target?0:.25};
}

export function auditDepth(r){
  return r.mode==='synergyMyopic'?1:Math.min(4,r.episodes-r.episode);
}
const values=new Map();
export function auditPrice({scopes,profile,masks,changes,tick,reads,renewal,disableReads,draw}){
  if(!Number.isInteger(renewal.episode)||profile.history.length>renewal.episode)throw Error('future synergy history');
  if(scopes.length!==2||masks[scopes[0]].length!==tick||masks[scopes[1]].length!==tick)throw Error('misaligned synergy masks');
  const [a,b]=scopes, h=profile.history,n=auditDepth(renewal);
  const map=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
  const laws=map(s=>independentActionLaw(scopes,s));
  const value=p=>10*p-.2-.1-1-.4-.5*(1-p);
  const rates=scopes.map(s=>(1+changes[s].filter(Boolean).length)/(2+changes[s].length));
  const availability=rates[0]*rates[1]*Math.min(...rates);
  const lawsSpread=(laws[a].probabilities[a]-laws[b].probabilities[a])*10.5;
  const gain=p=>lawsSpread*Math.abs(p-.5)*availability;
  const mix=(s,v)=>scopes.reduce((m,i)=>m+laws[s].probabilities[i]*v[i],0);
  // Directly average both pair values and both allowed stochastic action
  // laws. Returns include every future window, including the blind ones.
  function final(p){
    return [p,1-p].reduce((sum,x)=>sum+.5*Math.max(...scopes.map(s=>mix(s,{[a]:value(x),[b]:value(1-x)}))),0);
  }
  function inspect(prefix,i,d){
    const p=predict(prefix,i);
    return gain(p)-.4+p*next(prefix+(2*i),d-1)+(1-p)*next(prefix+(2*i+1),d-1);
  }
  function next(prefix,d){
    if(!d||disableReads)return d*3*value(.5);
    const key=prefix+'/'+d;
    if(!values.has(key)){
      const v=Math.max(0,inspect(prefix,0,d),inspect(prefix,1,d));
      if(values.size>40000)values.clear();
      values.set(key,v);
    }
    return values.get(key);
  }
  const seen=readSlot(scopes,masks);
  const actual=auditForecast(scopes,profile,masks).validity;
  const now=map(s=>value(actual[s]*((1+changes[s].filter(Boolean).length)/(2+changes[s].length))));
  const greedy=now[b]>now[a]?b:a;
  const can=reads&&!disableReads&&tick<2;
  const action=draw<laws[greedy].thresholds[a]?a:b;
  let future=next(h+'-',n-1),end=value(.5);
  if(seen){
    const p=predict(h,seen.i);
    future=p*next(h+(2*seen.i),n-1)+(1-p)*next(h+(2*seen.i+1),n-1);
    end=final(p);
  }
  const credit=seen&&tick<2?gain(predict(h,seen.i)):0;
  const blind=map(s=>now[s]+(3*n-tick-1)*value(.5)+credit);
  const peer=s=>'inspect:'+(s===a?b:a);
  let skip=next(h+'-',n-1);
  if(tick===0&&can)skip=Math.max(skip,inspect(h,1,n));
  const branches=map(s=>{
    const base=now[s]+(3*n-tick-1)*value(.5);
    return {none:base+skip,...(can?{[peer(s)]:base+inspect(h,tick,n)}:{})};
  });
  const returns=branches[action];
  const purchase=can?inspect(h,tick,n):-Infinity;
  const val=map(s=>mix(s,blind)+Math.max(skip,purchase));
  const selected=can&&returns[peer(action)]>returns.none+1e-10?peer(action):'none';
  return {returns,selected,never:mix(greedy,blind),experiment:{greedy,preferred:greedy,values:val},
    contingent:{version:'action-conditioned-read.v1',action,branches,expected:val[greedy],neverGivenAction:blind[action]}};
}







