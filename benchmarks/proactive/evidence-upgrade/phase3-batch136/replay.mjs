// Conditional randomization only. Keep the task and training fixed. No native cost claims.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const read=p=>readFileSync(new URL(p,import.meta.url));
const {cases}=JSON.parse(read('./inputs.json'));
const {paths}=JSON.parse(read('./scores.json'));
const grid=2**48,H=Math.floor(grid*19/20)/grid,L=Math.floor(grid/20)/grid;
const worlds=[];
for(let i=1;i<10;i+=2)for(let j=1;j<10;j+=2)for(const s of [-1,0,1]){
  const xy=s===0?4*i*j:i*j+30*(s===1?Math.min(i,j):Math.max(0,i+j-10));
  worlds.push([400-40*i-40*j+xy,40*j-xy,40*i-xy,xy].map(x=>x/400));
}
// Symbol 0..3 is a full outcome, 4/5 or 6/7 is one label on role 0 or 1.
function probability(p,key){
  switch(key){
    case 4:return p[0]+p[1];
    case 5:return p[2]+p[3];
    case 6:return p[0]+p[2];
    case 7:return p[1]+p[3];
    default:return p[key];
  }
}
const table=Array.from({length:8},(_,s)=>worlds.map(w=>probability(w,s)));
const n=worlds.length;
const starts=cases.map((c,i)=>{
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-tree.json.gz')));
  assert.equal(t.key,paths[i].key);
  return t.checkpoints[0];
});

// Unnormalized latent mass keeps the component evidence automatically.
// Since every run is bounded, scaling once per symbol suffices.
const jump=[0,1/24,1/4,1/4,1/4,1/4,1/8];
const diff=worlds.map(c=>c[2]-c[1]);
const classes=jump.map((_,k)=>Array.from({length:n},(_,i)=>{
  const x=Math.floor(i/15),y=Math.floor(i/3)%5;
  return k===3?x-y+4:k===4?y*3+i%3:k===5?x*3+i%3:0;
}));
const size=classes.map(cs=>cs.map(c=>cs.filter(z=>z===c).length));
const flipped=Array.from({length:n},(_,i)=>3*Math.floor(i/15)+15*(Math.floor(i/3)%5)+i%3);
import {evaluateContinuation} from '../../../../src/runtime/file-paired-continuation.ts';
function select(mode,rank,ref,mass){
  if(mode==='weak'||mode==='strong')return rank===Number(mode==='weak')?.875:.125;
  if(['fair','frozen','reset','static'].includes(mode))return .5;
  const probabilities=mass.map(w=>w.reduce((v,x)=>v+x,0));
  const states=mass.map((w,k)=>Array.from(w,x=>x/probabilities[k]));
  const forecast=evaluateContinuation({kernels:['stay','standard','fast','level','left','right','swap'],states,probabilities},ref);
  const key=['one','open'].includes(mode)?mode:'total';
  const gap=forecast[0][key]-forecast[1][key];
  if(Math.abs(gap)<=1e-10)return .5;
  return (gap>0)===(mode==='reverse')?.125:.875;
}
function simulate(i,mode,coins,draws,original=false,observeGap=null,offset=null){
  const start=starts[i],c=cases[i],f=start.anchor;
  const ref=Number(f[1]>f[2]+1e-12);
  const kinds=[0,1,2,3,4,5,6];
  const flat=mode==='static'||mode==='reset';
  const moving=!flat&&mode!=='frozen';
  const mass=moving?kinds.map(()=>Float64Array.from(start.weights,x=>x/kinds.length)):[];
  const bins=new Float64Array(15),trace=[];
  let hits=0,unpaid=0,conditional=0;
  const expected=original?paths[i].scores[mode]:null;
  const startAt=offset??0,stop=offset===null?64:60+offset;
  for(let t=0;t<stop;t++){
    let gap=0;
    for(const w of mass)for(let z=0;z<n;z++)gap+=w[z]*diff[z];
    observeGap?.(t,gap);
    const rank=flat?0:!moving?ref:Math.abs(gap)<=1e-12?ref:Number(gap<0);
    const paid=t>=startAt&&(t-startAt)%4===0&&mode!=='noRead';
    const prob=paid?select(mode,rank,ref,mass):0;
    const k=paid?Number(coins[(t-startAt)>>2]>=grid*prob):rank;
    const y=c.values[t+32].map(v=>Number(0<=v&&v<=1000));
    const chosen=draws[t]<(paid&&!y[k]?L:H)*grid?k:1-k;
    const extra=paid&&chosen!==k;
    if(t>=startAt)hits+=y[chosen];
    if(t>=startAt&&(t-startAt)%4!==0){
      unpaid+=y[chosen];
      conditional+=H*y[k]+(1-H)*y[1-k];
    }
    trace.push([k,Number(paid),chosen,y[chosen],y[chosen]-y[draws[t]<grid*H?k:1-k],Number(extra)]);
    if(!moving)continue;
    const flip=mode==='shuffle'?c.swaps[t+32]:0;
    let obs=table[4+2*(chosen^flip)+y[chosen]];
    if(extra)obs=mode==='masked'?table[4+2*k+y[k]]:table[2*y[flip]+y[1-flip]];
    let total=0;
    for(let h=0;h<kinds.length;h++){
      const id=kinds[h],w=mass[h],p=jump[id],g=classes[id];
      bins.fill(0);
      for(let z=0;z<n;z++){
        const v=w[z]*obs[z];
        w[z]=v;total+=v;bins[g[z]]+=v;
      }
      if(id===6){
        for(let z=0;z<n;z++){
          const j=flipped[z];
          if(j>z){const d=p*(w[z]-w[j]);w[z]-=d;w[j]+=d;}
        }
      }else if(id!==0){
        for(let z=0;z<n;z++)w[z]=(1-p)*w[z]+p*bins[g[z]]/size[id][z];
      }
    }
    for(const [h,w] of mass.entries()){
      let v=0;
      for(let z=0;z<n;z++){w[z]/=total;v+=w[z];}
      if(original)assert.ok(Math.abs(v-expected.events[t][1][h])<1e-10);
    }
  }
  if(original){
    assert.deepEqual(trace,expected.path.slice(32));
  }
  return {hits,unpaid,conditional,trace};
}

const seed='b136-evaluation-sensitivity-1';
function drawsFor(rep,i,identity=paths[i]){
    const {source,repeat}=identity;
    const raw=createHash('shake256',{outputLength:80*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),draws:num.slice(16)};
}
export {seed,simulate,cases,paths,read,drawsFor};
