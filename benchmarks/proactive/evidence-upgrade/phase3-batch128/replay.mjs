// Post hoc only. Keep the task and training fixed. No native cost claims.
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
const gap=worlds.map(w=>w[2]-w[1]);
const n=worlds.length;
const starts=cases.map((c,i)=>{
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-value.json.gz')));
  assert.equal(t.key,paths[i].key);
  return t.checkpoints[0];
});

function simulate(i,mode,coins,draws,original=false,until=undefined){
  const f=starts[i].anchor;
  const F=f[2]-f[1];
  const ref=Number(F< -1e-12);
  const m=starts[i].weights.slice();
  let odds=1,hits=0,unpaid=0,switches=0,laterChange=0,probes=0;
  const trace=[];
  for(let t=0;t<64;t++){
    const y=cases[i].values[32+t].map(x=>Number(x>=0&&x<=1000));
    const cell=2*y[0]+y[1];
    let s=0;
    for(let j=0;j<n;j++)s+=gap[j]*m[j];
    const blended=mode==='frozen'?F:(F+odds*s)/(1+odds);
    const preferred=Math.abs(blended)<=1e-12?ref:Number(blended<0);
    const read=t%4===0&&mode!=='noRead';
    let k=preferred;
    if(read){
      let d=0;
      if((until===undefined||t/4<until)&&['value','reverse','masked'].includes(mode)){
        // Difference in optimized next hit probabilities. The average of
        // next marginals is a martingale across observation partitions
        // after the same hazard step. Only absolute gaps need enumeration.
        const symbolGaps=table.map((row,key)=>{
          let term=0;
          for(let j=0;j<n;j++)term+=row[j]*m[j]*gap[j];
          return Math.abs(F*probability(f,key)+odds*23/24*term)/(1+odds);
        });
        const value=role=>{
          let a=L*symbolGaps[4+2*role]+H*symbolGaps[5+2*role];
          for(let z=0;z<4;z++)a+=(1-((z>>(1-role))&1?H:L))*symbolGaps[z];
          return a;
        };
        d=10.5*(H-.5)*(value(0)-value(1));
      }
      const cut=Math.abs(d)<=1e-10 ? .5 : .5+(mode==='reverse'?-1:1)*Math.sign(d)/8;
      k=Number(coins[t/4]>=cut*grid);
      probes++;
    }else if(t%4!==0)switches+=Number(preferred!==ref);
    const chosen=draws[t]<(read&&!y[k]?L:H)*grid?k:k^1;
    const extra=read&&chosen!==k;
    hits+=y[chosen];
    if(t%4!==0){
      unpaid+=y[chosen];
      laterChange+=y[chosen]-y[draws[t]<H*grid?ref:ref^1];
    }
    if(original||until!==undefined)trace.push([k,Number(read),chosen,y[chosen],y[chosen]-y[draws[t]<H*grid?k:k^1],Number(extra)]);
    if(mode==='frozen')continue;
    const sym=extra&&mode!=='masked'?cell:4+2*chosen+y[chosen];
    let likelihood=0;
    for(let j=0;j<n;j++){
      m[j]*=table[sym][j];
      likelihood+=m[j];
    }
    odds*=likelihood/probability(f,sym);
    for(let j=0;j<n;j++)m[j]=(23*m[j]/likelihood+1/n)/24;
  }
  if(original)assert.deepEqual(trace,paths[i].scores[mode].path.slice(32));
  assert.equal(probes,mode==='noRead'?0:16);
  return {hits,unpaid,switches,laterChange,...(until===undefined?{}:{rows:trace})};
}

const seed='b128-evaluation-sensitivity-1';
function drawsFor(rep,i){
    const {source,repeat}=paths[i];
    const raw=createHash('shake256',{outputLength:80*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),draws:num.slice(16)};
}
export {seed,simulate,cases,paths,read,drawsFor};
