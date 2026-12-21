// Exact persistent hidden worlds. Enumerate future action bits and
// chosen labels, not hidden outcomes. Search for a deterministic
// reversal of the best inspection when later observations matter.
import assert from 'node:assert/strict';
const G=2**48,H=Math.floor(.95*G)/G,L=Math.floor(.05*G)/G;
const total=w=>w.reduce((a,b)=>a+b,0);
function experiment(q,w,depth,condition=true){
  const m=(w,j)=>w.reduce((s,p,i)=>s+p*q[i][j],0);
  function days(w,d){
    const k=Number(m(w,1)-m(w,0)>1e-12*total(w));
    let value=H*m(w,k)+(1-H)*m(w,k^1);
    if(d===1)return value;
    if(!condition)return value*d;
    for(const j of [0,1])for(const y of [0,1]){
      const next=w.map((p,i)=>p*(j===k?H:1-H)*(y?q[i][j]:1-q[i][j]));
      value+=days(next,d-1);
    }
    return value;
  }
  return [0,1].map(j=>{
    let score=0;
    for(const y of [0,1]){
      const keep=y?H:L;
      const known=w.map((p,i)=>p*(y?q[i][j]:1-q[i][j]));
      score+=keep*(y*total(known)+days(known,depth));
      for(const z of [0,1]){
        const both=known.map((p,i)=>p*(z?q[i][1-j]:1-q[i][1-j]));
        score+=(1-keep)*(z*total(both)+days(both,depth));
      }
    }
    return score;
  });
}
const q=[[.1,.9],[.9,.1],[.3,.5]];
let example;
for(let i=1;i<20&&!example;i++)for(let j=1;i+j<20;j++){
  const w=[i/20,j/20,1-(i+j)/20];
  const a=experiment(q,w,1),b=experiment(q,w,3),p=experiment(q,w,3,false);

  if((a[1]-a[0])*(b[1]-b[0])< -1e-6){
    example={w,a,b,p};break;
  }
}
console.log(example);
assert.ok(example && example.p[1]>example.p[0] && example.b[0]>example.b[1]);
const {evaluateContinuation}=await import('../../../../src/runtime/file-paired-continuation.ts');
const states=Array(75).fill(0);
for(const [idx,w] of example.w.entries()){
  const [l,r]=q[idx];
  states[((l*10-1)/2*5+(r*10-1)/2)*3+1]=w;
}
const test=evaluateContinuation({states:[states],probabilities:[1],kernels:['stay']},0);
for(const [name,scores] of [['one',example.a],['total',example.b],['open',example.p]]){
  scores.forEach((x,j)=>assert.ok(Math.abs(test[j][name]-x)<1e-11));
}
