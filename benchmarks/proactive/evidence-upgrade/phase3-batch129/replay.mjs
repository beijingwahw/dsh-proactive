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
  const t=JSON.parse(gunzipSync(read('./traces/'+c.key+'-gate.json.gz')));
  assert.equal(t.key,paths[i].key);
  return t.checkpoints[0];
});

function simulate(i,mode,coins,draws,original=false,delayed=null){
  const f=starts[i].anchor, F=f[2]-f[1];
  const ref=Number(F< -1e-12);
  const m=starts[i].weights.slice();
  const tested=['gate','masked','shuffle','noRead'].includes(mode);
  const wealth=[1,1,1];
  let odds=1,hits=0,unpaid=0,switches=0,laterChange=0,probes=0;
  const trace=[];
  for(let t=0;t<64;t++){
    const y=cases[i].values[32+t].map(x=>Number(x>=0&&x<=1000));
    const shadow=[0,0,0,0];
    for(let k=0;k<4;k++)for(let j=0;j<n;j++)shadow[k]+=table[k][j]*m[j];
    const s=shadow[2]-shadow[1];
    const blended=(F+odds*s)/(1+odds);
    const proposal=shadow[1+ref]-shadow[2-ref]>1e-12;
    const total=delayed?3*delayed.capital():wealth[0]+wealth[1]+wealth[2];
    const change=proposal&&total>=30;
    const preferred=tested?ref^Number(change):mode==='track'?Number(s< -1e-12):
      mode==='blend'?(Math.abs(blended)<=1e-12?ref:Number(blended<0)):
      mode==='frozen'?ref:0;
    if(original&&tested){
      const recorded=paths[i].scores[mode].events[t];
      assert.equal(recorded[0],t+32);
      assert.equal(recorded[2],proposal);
      assert.equal(recorded[3],change);
      assert.ok(Math.abs(Math.log(total/3/recorded[1]))<1e-10);
    }
    const read=t%4===0&&mode!=='noRead';
    const k=read?Number(coins[t/4]>=grid/2):preferred;
    probes+=Number(read);
    const chosen=draws[t]<(read&&!y[k]?L:H)*grid?k:k^1;
    const extra=read&&chosen!==k;
    hits+=y[chosen];
    if(t%4!==0){
      switches+=Number(preferred!==ref);
      unpaid+=y[chosen];
      laterChange+=y[chosen]-y[draws[t]<H*grid?ref:ref^1];
    }
    if(original)trace.push([k,Number(read),chosen,y[chosen],y[chosen]-y[draws[t]<H*grid?k:k^1],Number(extra)]);
    if(['frozen','reset','static'].includes(mode))continue;
    const bit=mode==='shuffle'?cases[i].swaps[t+32]:0;
    const role=mode==='masked'&&read?k:chosen;
    const sym=extra&&mode!=='masked'?2*(y[0]^bit)+(y[1]^bit):4+2*role+(y[role]^bit);
    if(tested){
      const weak=ref?[.21,.09,.49,.21]:[.21,.49,.09,.21];
      const strong=ref?[.09,.01,.81,.09]:[.09,.81,.01,.09];
      const factors=[1,1,1];
      for(const [j,q] of [shadow,weak,strong].entries()){
        if(q[1+ref]<=q[2-ref])continue;
        const p=probability(q,sym);
        if(read){
          const other=sym<4?(sym===0||sym===3?sym:sym^3):sym^2;
          factors[j]=2*p/(p+probability(q,other));
        }else{
          const marginal=H*probability(q,4+2*k+sym%2)+(1-H)*probability(q,4+2*(1-k)+sym%2);
          factors[j]=p/marginal;
        }
      }
      if(delayed)delayed.take(factors);
      else for(let j=0;j<3;j++)wealth[j]*=factors[j];
    }
    const likelihood=probability(shadow,sym);
    odds*=likelihood/probability(f,sym);
    for(let j=0;j<n;j++)m[j]=(23*m[j]*table[sym][j]/likelihood+1/n)/24;
  }
  if(original)assert.deepEqual(trace,paths[i].scores[mode].path.slice(32));
  assert.equal(probes,mode==='noRead'?0:16);
  return {hits,unpaid,switches,laterChange};
}

const seed='b129-evaluation-sensitivity-1';
function drawsFor(rep,i){
    const {source,repeat}=paths[i];
    const raw=createHash('shake256',{outputLength:80*6}).update(JSON.stringify([seed,rep,source,repeat])).digest();
    const num=Array.from({length:80},(_,j)=>raw.readUIntBE(j*6,6));
    return {coins:num.slice(0,16),draws:num.slice(16)};
}
export {seed,simulate,cases,paths,read,drawsFor};
