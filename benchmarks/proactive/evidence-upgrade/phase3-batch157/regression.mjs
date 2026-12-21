import { GuardedInspection } from '../../../../src/runtime/file-inspection-guard.ts';
import { InspectionStopping } from '../../../../src/runtime/file-inspection-stopping.ts';
import assert from 'node:assert/strict';

const id=i=>i.toString(16).padStart(64,'0');
const sign=(l,h)=>l>0?'positive':h<0?'negative':l===0&&h===0?'equal':'inconclusive';
const job=(weights,n,offset,odds)=>{
  const p={available:[],terms:[],forecasts:[],direct:[],retainReads:96+offset,maskReads:96};
  for(const [i,c] of weights.entries()){
    if(i<n)p.available.push({revision:id(i),operation:'op1.'+id(i)});
    p.forecasts.push({revision:id(i),numerator:odds[i]??512});
    for(let j=0;j<Math.abs(c);j++)p.terms.push({event:id(p.terms.length+100),revision:id(i),sign:Math.sign(c)});
  }
  return p;
};
function run(s,mask){
  const out=[];
  while(s.status().next){
    const q=s.status().next;
    const k=parseInt(q.revision,16);
    const w={...q,qualifies:Boolean(mask&(1<<k))};
    const next=s.accept(w);
    assert.deepEqual(s.accept(w),next);
    assert.throws(()=>s.accept({...w,qualifies:!w.qualifies}));
    assert.equal(next.used,out.length+1);
    out.push(k);
  }
  return {reason:s.status().reason,n:out.length};
}
let tested=0;
for(let t=0;t<42;t++){
  const n=t%5+1;
  const weights=Array.from({length:n+t%3},(_,k)=>(t%2&&k<n?1:1+(k+t)%3)*((k*7+t)%3?1:-1));
  const p=job(weights,n,((t*3)%5)-2,weights.map((_,k)=>1+(t*349+k*73)%1023));
  for(let mask=0;mask<(1<<n);mask++){
    const v=-4*(p.retainReads-p.maskReads)+105*weights.slice(0,n).reduce((s,w,i)=>s+w*Number(Boolean(mask&(1<<i))),0);
    const gap=weights.slice(n);
    const result=sign(v+105*gap.reduce((s,w)=>s+Math.min(0,w),0),v+105*gap.reduce((s,w)=>s+Math.max(0,w),0));
    for(const limit of [n,Math.max(0,n-1),Math.floor(n/2)]){
      const standard=run(new InspectionStopping(p,'width',limit),mask);
      for(const allowance of [0,1,2]){
        const x=run(new GuardedInspection(p,limit,allowance),mask);
        assert.ok(x.n<=limit&&x.n<=standard.n+allowance);
        if(x.reason!=='budget')assert.equal(x.reason,result);
        if(standard.reason!=='budget')assert.equal(x.reason,standard.reason);
        tested++;
      }
    }
  }
}
const p=job(Array(8).fill(1),8,0,Array.from({length:8},(_,i)=>50+125*i));
assert.deepEqual(run(new InspectionStopping(p,'threshold',8),1),{reason:'positive',n:8});
for(let slack=0;slack<8;slack++)assert.equal(run(new GuardedInspection(p,8,slack),1).n,1+slack);
for(const allowance of [-1,193,null,1.5,NaN])assert.throws(()=>new GuardedInspection(p,8,allowance));
const original=new GuardedInspection(p,8,2);
const before=original.status();
assert.throws(()=>original.accept({...before.next,qualifies:null}));
assert.throws(()=>original.accept({...before.next,operation:'op1.'+id(99),qualifies:true}));
p.terms.length=0;
p.available.reverse();
const stale=original.status();
stale.guard.charged=900;
assert.deepEqual(original.status(),before);
assert.deepEqual(run(original,1),{reason:'positive',n:3});
console.log(tested,'guarded mixed-sign, inaccessible-label and budget cases verified.');
