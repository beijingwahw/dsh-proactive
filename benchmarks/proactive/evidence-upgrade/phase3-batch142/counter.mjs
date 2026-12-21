// Synthetic invariance and sign tests, excluded from scored histories.
import assert from 'node:assert/strict';
import {allocation} from '../../../../src/runtime/file-paired-acquisition.ts';
import {horizonChoice} from '../../../../src/runtime/file-paired-horizon.ts';
const zero={pass:.5,future:0,change:0,later:[.5,.5,.5],net:.4};
const left={...zero,change:.5};
const f={options:[left,zero]};
const near=allocation('impact',f);
assert.deepEqual(near,[1,14,1]);
const check=(x,y)=>assert.ok(Math.abs(x-y)<1e-12);
const h=horizonChoice('horizon',0,f);
check(h.contrast.near,.075531976326/2);
check(h.contrast.tail,-.145523412954/2);
check(h.contrast.total,(.075531976326-.145523412954)/2);
assert.deepEqual(h.parts,[1,1,14]);
assert.deepEqual(horizonChoice('short',0,f).parts,near);
for(let t=0;t<64;t+=4){
  const a=horizonChoice('horizon',t,f);
  if(t%16===0)assert.deepEqual(a,h);
  else assert.deepEqual(a,{parts:near});
}
// Equal low marginals times a zero gap must survive JSON persistence.
const low={...zero,pass:.25};
const receipt=horizonChoice('short',0,{options:[low,low]});
assert.deepEqual(JSON.parse(JSON.stringify(receipt)),receipt);
const mirror=horizonChoice('horizon',0,{options:[zero,left]});
for(const name of ['near','tail','total'])check(mirror.contrast[name],-h.contrast[name]);
assert.deepEqual(mirror.parts,[1,14,1]);
assert.deepEqual(horizonChoice('horizon',0,{options:[zero,zero]}).parts,[1,7.5,7.5]);
assert.deepEqual(horizonChoice('horizon',0,{options:[left,{...zero,net:0}]}).parts,near);
assert.deepEqual(horizonChoice('horizon',0,{options:[{...left,net:-.1},{...zero,net:1e-10}]}).parts,[14,1,1]);
assert.deepEqual(horizonChoice('risk',0,{options:[{...left,net:.5},{...zero,net:.4}]}).parts,[14,1,1]);
assert.deepEqual(horizonChoice('risk',0,{options:[{...left,net:.500001},{...zero,net:.4}]}).parts,[1,14,1]);
assert.equal(horizonChoice('safe',0,f).gate,'impact-fallback');
for(const t of [-4,2,64,NaN])assert.throws(()=>horizonChoice('horizon',t,f));
assert.throws(()=>horizonChoice('horizon',0,{options:[{...left,pass:NaN},zero]}));
console.log('Synthetic signed horizon, symmetry, cost threshold and fallback verified.');
