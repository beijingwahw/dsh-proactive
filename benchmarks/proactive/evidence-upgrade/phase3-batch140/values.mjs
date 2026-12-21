// Exact finite game for one archived trajectory. Player i reveals one
// extra label after window times[i]. Bit t in an action word selects role 1.
import assert from 'node:assert/strict';

function choose(n,k){
  let x=1;
  for(let j=1;j<=k;j++)x=x*(n-j+1)/j;
  return x;
}
function firstBit(x){
  return (x&-x).toString(2).length-1;
}
export function attribute(hits,words,times){
  const n=times.length,N=2**n;
  assert.ok(n<=16&&hits.length===N&&words.length===N);
  for(const [j,t] of times.entries())
    assert.ok(Number.isInteger(t)&&t>=0&&t<64&&(j===0||t>times[j-1]));
  const size=new Uint8Array(N),bySize=Array(n+1).fill(0);
  for(let m=0;m<N;m++){
    assert.ok(Number.isInteger(hits[m])&&hits[m]>=0&&hits[m]<=48);
    assert.ok(typeof words[m]==='bigint'&&words[m]>=0n&&words[m]<(1n<<64n));
    if(m)size[m]=size[m&(m-1)]+1;
    bySize[size[m]]+=hits[m]-hits[0];
  }
  const half=bySize.reduce((x,y)=>x+y,0)/N;
  for(let j=0;j<=n;j++)bySize[j]/=choose(n,j);
  const events=times.map((t,i)=>{
    const b=1<<i;
    const sums=Array(n).fill(0);
    let low=Infinity,high=-Infinity,changed=0,pivotal=0,first=64,positive=0,negative=0;
    for(let m=0;m<N;m++){
      if(m&b)continue;
      const delta=hits[m+b]-hits[m],diff=words[m+b]^words[m];
      if(diff){
        changed++;
        first=Math.min(first,firstBit(diff));
      }else assert.equal(delta,0);
      if(delta!==0)pivotal++;
      if(delta>0)positive++;
      if(delta<0)negative++;
      low=Math.min(low,delta);
      high=Math.max(high,delta);
      sums[size[m]]+=delta;
    }
    assert.ok(first>t);
    const perSize=sums.map((x,k)=>x/choose(n-1,k));
    const shapley=perSize.reduce((x,y)=>x+y,0)/n;
    return {t,first:first===64?null:first,changed,pivotal,positive,negative,low,high,
      alone:hits[b]-hits[0],drop:hits[N-1]-hits[N-1-b],shapley,perSize};
  });
  const gain=hits[N-1]-hits[0];
  assert.ok(Math.abs(events.reduce((s,e)=>s+e.shapley,0)-gain)<1e-10);
  return {gain,half,bySize,events};
}
