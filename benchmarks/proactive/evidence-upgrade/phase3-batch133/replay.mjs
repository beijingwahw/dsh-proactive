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
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-minimax.json.gz')));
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
function simulate(i,mode,coins,draws,original=false,slot=0,archive=null,intervention=null){
  // Fixed-task diagnostics can enable a subset of purchases. Keep the
  // original time-indexed coins and action draws, even on skipped days.
  const keep=intervention?.mask??65535;
  const start=archive?.start??starts[i],c=archive?.c??cases[i];
  const f=start.anchor;
  const ref=Number(f[1]>f[2]+1e-12);
  const kinds=[0,1,2,3,4,5,6];
  const flat=mode==='static'||mode==='reset';
  const moving=!flat&&mode!=='frozen';
  const mass=moving?kinds.map(()=>Float64Array.from(start.weights,x=>x/kinds.length)):[];
  const bins=new Float64Array(15);
  let hits=0,unpaid=0,switches=0,laterChange=0,probes=0;
  // Each suffix holds an unnormalized evidence mass and two counts.
  const strength=mode==='fresh'?0:3;
  const init=strength*f[1]/(f[1]+f[2]);
  let suffix=[[1,1+init,1+strength-init]];
  const a0=1/(1+Math.sqrt(2-H)),b0=(2-H*a0)/(2-H);
  const radius=mode==='prior'?2:mode==='legacy'?1.5:mode==='masked'?1:b0;
  const rate=1/(2*radius*radius),anchor=f[1]-f[2];
  let weightF=1,weightA=1;
  let right=1/16+7/8*(1+init)/(2+strength);
  const trace=[];
  const expected=original?(archive?.expected??paths[i].scores[mode]):null;
  for(let t=0;t<64;t++){
    let gap=0;
    for(const w of mass)for(let z=0;z<n;z++)gap+=w[z]*diff[z];
    const proposal=flat?0:!moving?ref:Math.abs(gap)<=1e-12?ref:Number(gap<0);
    const side=Math.abs(2*right-1)<=1e-12?ref:Number(right>.5);
    const guard=side===proposal?side:ref;
    let rank=proposal;
    const combine=['minimax','prior','legacy','masked','shuffle','noRead'].includes(mode);
    if(mode==='guard')rank=guard;
    if(mode==='average'||combine){
      const mass=x=>weightF*Math.exp(-rate*(anchor-x)**2)+weightA*Math.exp(-rate*(gap+x)**2);
      const pred=mode==='average'?(anchor-gap)/2:radius/2*Math.log(mass(radius)/mass(-radius));
      rank=Math.abs(pred)<=1e-12?ref:Number(pred>0);
    }
    const paid=!!(keep&(1<<(t>>2)))&&t%4===slot&&mode!=='noRead'&&mode!=='adaptNone';
    const k=paid?Number(coins[t>>2]>=grid/2):rank;
    probes+=Number(paid);
    const y=c.values[t+32].map(v=>Number(0<=v&&v<=1000));
    const chosen=draws[t]<(paid&&!y[k]?L:H)*grid?k:1-k;
    const extra=paid&&chosen!==k;
    hits+=y[chosen];
    if(t%4!==slot){
      switches+=Number(k!==ref);
      unpaid+=y[chosen];
      laterChange+=y[chosen]-y[draws[t]<grid*H?ref:1-ref];
    }
    if(intervention)intervention.days.push({first:k,rank,chosen,hit:y[chosen],paid});
    if(original)trace.push([k,Number(paid),chosen,y[chosen],y[chosen]-y[draws[t]<grid*H?k:1-k],Number(extra)]);
    if(!moving)continue;
    const flip=mode==='shuffle'?c.swaps[t+32]:0;
    const seen=mode==='masked'&&paid?k:chosen;
    // Withhold the inspected label or just the auxiliary score on the
    // marginal day. The verified native action always remains visible.
    const stage=intervention?.day===t||intervention?.day===-2?intervention.stage:2;
    const sym=stage!==0&&extra&&mode!=='masked'?2*y[flip]+y[1-flip]:4+2*(seen^flip)+y[seen];
    if(paid&&combine&&stage===2){
      let a=a0,b=b0,e=b0;
      if(mode==='prior'){
        const q=[0,0,0,0];
        for(const w of mass)for(let h=0;h<n;h++)for(let l=0;l<4;l++)q[l]+=w[h]*worlds[h][l];
        const d=q[1]+q[2];
        const costs=[H*(q[3]+d/2),L*(q[0]+d/2),(1-(H+L)/2)*d];
        const con=[H/2,L/2,1-(H+L)/2];
        const inv=costs.map((v,j)=>con[j]/v);
        const norm=inv.reduce((sum,v,j)=>sum+con[j]*v,0);
        [a,b,e]=inv.map(v=>v/norm);
      }else if(mode==='legacy'){
        a=b=.5;e=(1-(H+L)/4)/(1-(H+L)/2);
      }else if(mode==='masked')a=b=1;
      const signal=sym<4?((sym&1)-(sym>>1))*e:((sym>>1)===2?-1:1)*(sym&1?a:-b);
      weightF*=Math.exp(-rate*(signal-anchor)**2);
      weightA*=Math.exp(-rate*(signal+gap)**2);
    }
    if(sym===1||sym===2){
      const scale=suffix.reduce((a,r)=>a+r[0],0);
      suffix=suffix.map(([w,a,b])=>[w*7/8,a,b]);
      suffix.push([scale/8,1,1]);
      let evidence=0,forecast=0;
      for(const r of suffix){
        r[0]*=r[sym]/(r[1]+r[2]);
        r[sym]++;
        evidence+=r[0];forecast+=r[0]*r[1]/(r[1]+r[2]);
      }
      right=1/16+7/8*forecast/evidence;
    }
    const obs=table[sym];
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
  if(original)assert.deepEqual(trace,expected.path.slice(32));
  assert.equal(probes,(mode==='noRead'||mode==='adaptNone'?0:keep.toString(2).split('1').length-1));
  return {hits,unpaid,switches,laterChange};
}

const seed='b133-evaluation-sensitivity-1';
function drawsFor(rep,i,identity=paths[i]){
    const {source,repeat}=identity;
    const raw=createHash('shake256',{outputLength:80*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),draws:num.slice(16)};
}
export {seed,simulate,cases,paths,read,drawsFor};
