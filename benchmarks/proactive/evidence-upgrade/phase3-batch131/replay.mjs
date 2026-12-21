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
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-timed.json.gz')));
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
// Independent projection via a fixed linear map from joint kernel/world
// mass to sixteen two-time probabilities. Read only pre-decision states.
const basis=classes.map((cs,h)=>cs.map((c,j)=>{
  const pool=h===6?[flipped[j]]:cs.flatMap((v,k)=>v===c?[k]:[]);
  const next=worlds[j].map((x,b)=>x*(1-jump[h])+jump[h]*pool.reduce((s,k)=>s+worlds[k][b],0)/pool.length);
  return worlds[j].flatMap(x=>next.map(y=>x*y));
}));
const direct=(a,k)=>a[3]+H*a[2-k]+(1-H)*a[1+k];
const inspection=(a,k)=>direct(a,k)+(H-L)*a[1+k];
const delta=(a,k)=>(inspection(a,0)+inspection(a,1))/2-direct(a,k);
const group=a=>Number(Math.abs(a[2]-a[1])>=(.2-1e-12)*a.reduce((s,v)=>s+v,0));
const adjust=(cal,b)=>Math.min(1.5,Math.max(.25,cal[b][0]/cal[b][1]));
function schedule(mass,ref,k,cal){
  const joint=new Float64Array(16);
  for(let h=0;h<mass.length;h++)for(let z=0;z<n;z++){
    const p=mass[h][z],v=basis[h][z];
    for(let i=0;i<16;i++)joint[i]+=p*v[i];
  }
  const row=z=>joint.subarray(4*z,4*z+4);
  const slice=[0,1,2,3].map(row);
  const sum=(a,b)=>a.map((x,j)=>x+b[j]);
  const single=[sum(row(0),row(1)),sum(row(2),row(3)),sum(row(0),row(2)),sum(row(1),row(3))];
  const q=slice.map(r=>r.reduce((s,x)=>s+x,0));
  const lift=a=>delta(a,rank(a))*adjust(cal,group(a));
  function rank(a){
    const gap=a[2]-a[1];
    return Math.abs(gap)<=1e-12*a.reduce((s,x)=>s+x,0)?ref:Number(gap<0);
  }
  // A paid singleton means the first role was also the final action.
  // Its branch probability depends only on the visible bit. The paired
  // symbol includes both ways of revealing the same cell.
  let early=lift(q),late=0;
  for(let h=0;h<4;h++){
    const y=single[h],v=direct(y,rank(y));
    early+=v*(h%2?H:L)/2;
    late+=(v+lift(y))*((h>>1)===k?H:1-H);
    const a=slice[h];
    early+=direct(a,rank(a))*(1-((h&1?H:L)+(h&2?H:L))/2);
  }
  return Math.abs(early-late)<=1e-10 ? .5:early>late?7/8:1/8;
}
function simulate(i,mode,coins,draws,when,original=false,offset=null,intervention={}){
  const start=offset??0, span=offset===null?64:60;
  const cal=[[1.5,1.5],[1.5,1.5]];
  let late=false;
  const f=starts[i].anchor;
  const ref=Number(f[1]>f[2]+1e-12);
  const kinds=[0,1,2,3,4,5,6];
  const flat=mode==='static'||mode==='reset';
  const moving=!flat&&mode!=='frozen';
  const mass=moving?kinds.map(()=>Float64Array.from(starts[i].weights,x=>x/kinds.length)):[];
  const bins=new Float64Array(15);
  let hits=0,unpaid=0,switches=0,laterChange=0,probes=0;
  const trace=[];
  for(let t=0;t<start+span;t++){
    let gap=0;
    for(const w of mass)for(let z=0;z<n;z++)gap+=w[z]*diff[z];
    const rank=flat?0:!moving?ref:Math.abs(gap)<=1e-12?ref:Number(gap<0);
    const pos=t-start,b=pos>>2;
    let paid=false;
    if(pos>=0&&pos%4===0&&mode!=='noRead'){
      const p=mode==='timed'||mode==='raw'?schedule(mass,ref,rank,cal):
        mode==='early'?1:mode==='late'?0:.5;
      paid=when[b]<grid*p;
      late=!paid;
    }else if(pos>=0&&pos%4===1)paid=late;
    if(intervention.force)paid=intervention.force[t];
    if(intervention.dates)intervention.dates.push(paid);
    const k=paid?Number(coins[b]>=grid/2):rank;
    probes+=Number(paid);
    const y=cases[i].values[t+32].map(v=>Number(0<=v&&v<=1000));
    const chosen=draws[t]<(paid&&!y[k]?L:H)*grid?k:1-k;
    const extra=paid&&chosen!==k;
    if(mode==='timed'&&paid){
      const q=[0,0,0,0];
      for(const w of mass)for(let z=0;z<n;z++)for(let j=0;j<4;j++)q[j]+=w[z]*worlds[z][j];
      const entry=cal[group(q)];
      entry[1]+=delta(q,rank);
      if(extra&&y[0]!==y[1]){
        const actual=[0,0,0,0];actual[2*y[0]+y[1]]=1;
        entry[0]+=delta(actual,rank)/(1-(H+L)/2);
      }
    }
    if(paid&&intervention.paidActions){
      if(intervention.force)assert.deepEqual([k,chosen,y[chosen]],intervention.paidActions.get(t));
      else intervention.paidActions.set(t,[k,chosen,y[chosen]]);
    }
    if(pos>=0)hits+=y[chosen];
    if(pos>=0&&pos%4>=2){
      switches+=Number(k!==ref);
      unpaid+=y[chosen];
      laterChange+=y[chosen]-y[draws[t]<grid*H?ref:1-ref];
    }
    if(original)trace.push([k,Number(paid),chosen,y[chosen],y[chosen]-y[draws[t]<grid*H?k:1-k],Number(extra)]);
    if(!moving)continue;
    const flip=mode==='shuffle'?cases[i].swaps[t+32]:0;
    const seen=mode==='masked'&&paid?k:chosen;
    const sym=extra&&mode!=='masked'?2*y[flip]+y[1-flip]:4+2*(seen^flip)+y[seen];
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
      if(original)assert.ok(Math.abs(v-paths[i].scores[mode].events[t][1][h])<1e-10);
    }
  }
  if(original)assert.deepEqual(trace,paths[i].scores[mode].path.slice(32));
  assert.equal(probes,(mode==='noRead'?0:span/4));
  return {hits,unpaid,switches,laterChange};
}

const seed='b131-evaluation-sensitivity-1';
function drawsFor(rep,i){
    const {source,repeat}=paths[i];
    const raw=createHash('shake256',{outputLength:96*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:96},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),when:num.slice(16,32),draws:num.slice(32)};
}
export {seed,simulate,cases,paths,read,drawsFor};
