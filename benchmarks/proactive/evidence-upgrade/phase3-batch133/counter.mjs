// Independent enumeration of observations under the actual native grid.
// D = right minus left. Treating a full pair as a random complete case
// silently attenuates the gap, while zero-filling the other bit is biased.
import { fileActionDistribution } from '../../../../src/runtime/file-action-sampling.ts';
import { probeEstimate } from '../../../../src/runtime/file-paired-probe.ts';
import assert from 'node:assert/strict';

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,[a,b].join(' / '));
const cells=[[false,false],[false,true],[true,false],[true,true]];
function check(score){
  return cells.map(y=>{
    const truth=Number(y[1])-Number(y[0]);
    let average=0,mse=0;
    for(const first of [0,1]){
      const law=fileActionDistribution([String(first),String(1-first)],String(y[first]?first:1-first));
      for(const act of [0,1]){
        const x=y.map((bit,k)=>first===k||act===k?bit:null);
        const z=score(first,x),p=law.probabilities[act]/2;
        average+=p*z;
        mse+=p*(z-truth)**2;
      }
    }
    return {bias:average-truth,mse};
  });
}
const previous=check((f,x)=>probeEstimate(1,f,x).contrast);
const complete=check((_,x)=>x.includes(null)?0:Number(x[1])-Number(x[0]));
assert.ok(Math.abs(complete[1].bias)>.49);
previous.forEach(v=>near(v.bias,0));
near(Math.max(...previous.map(x=>x.mse)),.25);
console.log('complete-pair bias',complete[1].bias,'B127',previous.map(x=>x.mse));

const {contrastSample,bound}=await import('../../../../src/runtime/file-paired-contrast.ts');
const improved=check(contrastSample);
improved.forEach(v=>near(v.bias,0));
const H=fileActionDistribution(['left','right'],'left').probabilities.left;
// For any candidate claiming worst variance v, let m be its mean on
// a successful singleton after role symmetrization. Necessarily
// |m| <= sqrt(v/H) and |1-m| <= sqrt(v*(2-H)/H).
const feasible=v=>Math.sqrt(v/H)+Math.sqrt(v*(2-H)/H)>=1;
let low=0,high=1;
for(let i=0;i<60;i++){
  const mid=(low+high)/2;
  if(feasible(mid))high=mid;else low=mid;
}
near(Math.max(...improved.map(x=>x.mse)),high);
assert.ok(high<.232&&!feasible(high-1e-10));
for(const y of cells)for(const f of [0,1])assert.ok(Math.abs(contrastSample(f,y))<=bound);
assert.throws(()=>contrastSample(0,[null,false]));
assert.throws(()=>contrastSample(2,[false,true]));
assert.throws(()=>contrastSample(0,[true,1]));
console.log('minimax',improved.map(x=>x.mse),high);
