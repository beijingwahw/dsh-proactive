import {InspectionAllocation,allocationModes} from '../../../../src/runtime/file-inspection-allocation.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const prior=JSON.parse(readFileSync(new URL('prior.json',import.meta.url)));
const modes=allocationModes,draw=2**47;
assert.deepEqual(JSON.parse(readFileSync(new URL('protocol.json',import.meta.url))).arms,modes);
const systems=modes.map(m=>new InspectionAllocation(prior,m,3));
const weight=[];
let prev;
for(let i=0;i<96;i++){
  const admissions=systems.map(x=>x.plan(i<32?[i%2,i%2,i%2]:[0,0,0]));
  const a=admissions[0];
  assert.equal(a.horizon,i<32?0:Math.min(4,95-i));
  if(i===32)assert.equal(a.selected,0);
  if(i<64)for(const x of admissions.slice(-2))assert.deepEqual({...x,mode:'full'},a);
  for(const x of admissions.slice(0,6))if(x.mode!=='frozen')assert.deepEqual(x.direct,a.direct);
  assert.deepEqual(a.direct,admissions[9].direct);
  assert.deepEqual(admissions[6].direct,admissions[7].direct);
  if(i>64)for(const m of [10,11])assert.deepEqual(admissions[m].quotes.map(x=>x.joint),prev[m].allocation);
  const states=systems.map((x,k)=>{
    const p=admissions[k];
    const facts=p.quotes.map((v,j)=>{
      const paid=p.selected===j;
      const values=i<32?[false,false]:j===0?[false,true]:[false,false];
      const inspected=paid?values[v.first]:null;
      const chosen=inspected===false?1-v.first:v.first;
      return {chosen,hit:values[chosen],inspected,draw};
    });
    if(i===32&&k===0){
      assert.throws(()=>x.plan([0,0,0]));
      assert.throws(()=>x.settle(facts.slice(0,2)));
      assert.throws(()=>x.settle([...facts.slice(0,2),{...facts[2],draw:-1}]));
      assert.throws(()=>x.settle([{...facts[0],inspected:null},...facts.slice(1)]));
      p.quotes[0].first=1-p.quotes[0].first;
    }
    const state=x.settle(facts);
    assert.throws(()=>x.settle(facts));
    if(i===32&&k===0){
      assert.deepEqual(state.evidence[0],{role:0,hit:false,disclosed:true});
      assert.notDeepEqual(state.direct[0],state.allocation[0]);
    }
    if(i===63&&k===11)assert.deepEqual(state.direct,state.allocation);
    assert.ok(state.spent<=Math.max(0,i-31));
    return state;
  });
  if(i===32)assert.deepEqual(states[0].direct,states[9].direct);
  assert.deepEqual(states[2].direct,states[2].allocation);
  assert.deepEqual(states[7].allocation,states[6].allocation);
  weight.push(states[0].weights);
  prev=states;
}
assert.equal(new Set(weight).size,96);
assert.throws(()=>systems[0].plan([0,0,0]));
console.log('Verified direct-label conservation, matched retention, batch atomicity and budget on synthetic files.');
