// Late votes do not change a frozen decision. An unweighted majority
// is not a posterior majority. All worlds below have valid pair laws.
import assert from 'node:assert/strict';
const disagree=[.3,.19,.21,.3],agree=[.3,.22,.18,.3];
const votes=[agree,agree,agree,agree,agree,agree,disagree];
function world(p){
  const probabilities=[p/6,p/6,p/6,p/6,p/6,p/6,1-p];
  const joint=agree.map((_,z)=>votes.reduce((s,v,i)=>s+probabilities[i]*v[z],0));
  assert.ok(joint[1]>joint[2]);
  return {probabilities,joint,forecasts:votes,reference:0,preferred:1,first:1,draw:null};
}
const a=world(.5),b=world(.8);
assert.equal(a.forecasts.filter(q=>q[1]>q[2]).length,6);
assert.ok(a.probabilities.slice(0,6).reduce((s,v)=>s+v)<2/3);
const {planTransfer}=await import('../../../../src/runtime/file-paired-transfer-price.ts');
const {filePriceProfile}=await import('../../../../src/runtime/file-paired-price-profile.ts');
assert.throws(()=>filePriceProfile.id='changed',TypeError);
assert.throws(()=>filePriceProfile.transfer[0]=1,TypeError);
const {readFileSync}=await import('node:fs');
const {createHash}=await import('node:crypto');
const raw=readFileSync(new URL('./fit.json',import.meta.url));
assert.deepEqual(filePriceProfile,{id:createHash('sha256').update(raw).digest('hex'),...JSON.parse(raw).winners});
const cfg={rule:'paired-transfer-price.v1',phase:0,mode:'transfer',coins:Array(16).fill(0)};
const bank={remaining:4,offers:[]};
for(const probabilities of [[1],Array(7),[2,-1,0,0,0,0,0],Array(7).fill(NaN)])
  assert.throws(()=>planTransfer(cfg,33,{...a,probabilities},bank),/invalid voting mixture/);
const first=planTransfer(cfg,33,a,bank);
assert.equal(first.price,0);
assert.equal(first.accept,true);
assert.equal(first.first,1);
const second=planTransfer(cfg,33,b,bank);
assert.equal(second.price,.1);
assert.equal(second.accept,false);
assert.equal(second.first,0);
assert.equal(planTransfer(cfg,33,world(2/3),bank).price,.1);
assert.equal(planTransfer(cfg,33,world(2/3-2e-12),bank).price,0);
assert.equal(planTransfer(cfg,33,a,{...bank,remaining:0}).accept,false);
assert.equal(planTransfer({...cfg,mode:'swappedPrice'},33,a,bank).accept,false);
assert.equal(planTransfer({...cfg,mode:'pooled'},33,a,bank).first,first.first);
console.log('weighted vote reversal, support threshold, exhausted credit, swapped prices checked');
