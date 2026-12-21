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
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-full.json.gz')));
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
// Conditional randomization on fixed tasks. The learning branch is
// chosen using the pre-inspection state, the route and the action bit.
const directions=jump.map((p,k)=>{
  let u=Float64Array.from(diff,x=>-x);
  return Array.from({length:15},()=>{
    const avg=new Float64Array(15);
    const g=classes[k];
    for(let i=0;i<n;i++)avg[g[i]]+=u[i];
    u=u.map((x,i)=>(1-p)*x+p*(k===6?u[flipped[i]]:avg[g[i]]/size[k][i]));
    return u;
  });
});
function admit(mode,first,bit,mass,t){
  if(mode==='first')return true;
  const z=first?bit*2:bit,other=z+(first?1:2);
  const a=new Float64Array(15),b=new Float64Array(15);
  let fail=0,pass=0;
  const horizon=mode==='entropy'?0:mode==='next'?1:Math.min(15,63-t);
  for(let h=0;h<mass.length;h++)for(let j=0;j<n;j++){
    const f=(1-L)*worlds[j][z]*mass[h][j];
    const g=(1-H)*worlds[j][other]*mass[h][j];
    fail+=f;pass+=g;
    for(let v=0;v<horizon;v++)if(v%4!==3){
      const y=directions[h][v][j];
      a[v]+=y*f;b[v]+=y*g;
    }
  }
  const p=pass/(fail+pass);
  if(mode==='entropy')return -p*Math.log(p)-(1-p)*Math.log1p(-p)>=.5;
  let gain=0;
  for(let d=0;d<horizon;d++)gain+=Math.max(0,a[d])+Math.max(0,b[d])-Math.max(0,a[d]+b[d]);
  return gain*(2*H-1)/(fail+pass)>1e-12;
}

const selected=Array.from({length:4},(_,k)=>{
  const first=k>>1,bit=k%2,z=first?bit*2:bit;
  return worlds.map(q=>(1-L)*q[z]+(1-H)*q[z+(first?1:2)]);
});
function simulate(i,mode,coins,draws,original=false,omit=-1){
  const start=starts[i],c=cases[i],f=start.anchor;
  const ref=Number(f[1]>f[2]+1e-12);
  const kinds=[0,1,2,3,4,5,6];
  const flat=mode==='static'||mode==='reset';
  const moving=!flat&&mode!=='frozen';
  const mass=moving?kinds.map(()=>Float64Array.from(start.weights,x=>x/kinds.length)):[];
  const bins=new Float64Array(15),trace=[];
  let hits=0,unpaid=0,conditional=0,writes=0,decoded=0,over=0,processed=0;
  const expected=original?paths[i].scores[mode]:null;
  for(let t=0;t<64;t++){
    let gap=0;
    for(const w of mass)for(let z=0;z<n;z++)gap+=w[z]*diff[z];
    const rank=flat?0:!moving?ref:Math.abs(gap)<=1e-12?ref:Number(gap<0);
    const paid=t%4===0&&mode!=='noRead';
    const k=paid?Number(coins[t>>2]>=grid/2):rank;
    const y=c.values[t+32].map(v=>Number(0<=v&&v<=1000));
    const chosen=draws[t]<(paid&&!y[k]?L:H)*grid?k:1-k;
    const extra=paid&&chosen!==k;
    hits+=y[chosen];
    if(t%4!==0){
      unpaid+=y[chosen];
      conditional+=H*y[k]+(1-H)*y[1-k];
    }
    trace.push([k,Number(paid),chosen,y[chosen],y[chosen]-y[draws[t]<grid*H?k:1-k],Number(extra)]);
    if(!moving)continue;
    const flip=mode==='shuffle'?c.swaps[t+32]:0;
    let obs=table[4+2*(chosen^flip)+y[chosen]];
    if(extra){
      const bit=y[chosen];
      let both=false;
      if(t===omit||mode==='aware')obs=selected[2*k+bit];
      else if(mode==='compact'||mode==='decode'){
        if(draws[t]<grid*H){
          const cell=bit*(k?2:1);
          obs=table[cell];decoded++;
        }else if(mode==='compact'&&writes<4)both=true;
        else over++;
      }else if(mode==='full'||mode==='shuffle')both=true;
      else if(mode!=='naive'){
        if(writes<4&&admit(mode,k,bit,mass,t))both=true;
        else obs=selected[2*k+bit];
      }
      if(both){
        obs=table[2*y[flip]+y[1-flip]];
        writes++;
      }
      processed++;
    }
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
    assert.equal(writes,expected.writes);
    assert.equal(decoded,expected.eval.event_decoded??0);
    assert.deepEqual(trace,expected.path.slice(32));
  }
  return {hits,unpaid,conditional,writes,decoded,over,processed,trace};
}

const seed='b134-evaluation-sensitivity-1';
function drawsFor(rep,i,identity=paths[i]){
    const {source,repeat}=identity;
    const raw=createHash('shake256',{outputLength:80*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),draws:num.slice(16)};
}
export {seed,simulate,cases,paths,read,drawsFor};
