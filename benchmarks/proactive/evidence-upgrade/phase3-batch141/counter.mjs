// Mechanism tests on hand-solved exogenous worlds, never scored as tasks.
import assert from 'node:assert/strict';
import {evaluateAcquisition,allocation,sampleChoice} from '../../../../src/runtime/file-paired-acquisition.ts';
const grid=2**48,H=Math.floor(grid*19/20)/grid,L=Math.floor(grid/20)/grid;
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-11,JSON.stringify([a,b]));
const path=(...atoms)=>{
  const law=new Float64Array(256);
  for(const [seq,p] of atoms)law[parseInt(seq,4)]+=p;
  return law;
};
// Role 0 always passes. Role 1 is the only signal of tomorrow's winner.
// Last two days are ties. Unpaid reveals role 1 only on exploration.
const law=path(['2200',.5],['3100',.5]);
const f=evaluateAcquisition(law,0,0);
close(f.none.immediate,(1+H)/2);
close(f.none.later[0],.5*H+(1-H)*H);
close(f.options[0].change,0);
close(f.options[0].net,-.4);
close(f.options[1].change,.5*H);
close(f.options[1].immediate,.5*(1+1-L));
close(f.options[1].future,.5*H*(2*H-1));
close(f.options[1].net,10.5*(f.options[1].immediate-(1+H)/2+f.options[1].future)-.4);
assert.deepEqual(allocation('acquire',f),[1,1,14]);
assert.deepEqual(allocation('myopic',f),[14,1,1]);
const flip=path(['1100',.5],['3200',.5]);
const other=evaluateAcquisition(flip,1,1);
close(other.options[0].change,f.options[1].change);
close(other.options[0].net,f.options[1].net);
// Even without inspecting, the selected file identifies the entire future.
const duplicate=evaluateAcquisition(path(['1111',.5],['2222',.5]),0,0);
for(const x of duplicate.options){
  close(x.change,0);
  close(x.future,0);
  close(x.net,10.5*(.5*(H+1-L)-.5)-.4);
}
assert.deepEqual(allocation('acquire',duplicate),[1,7.5,7.5]);
const constant=evaluateAcquisition(path(['3333',1]),0,0);
assert.deepEqual(allocation('acquire',constant),[14,1,1]);
assert.deepEqual(allocation('impact',constant),[14,1,1]);
const cap=grid/16;
for(const [u,k] of [[0,0],[cap-1,0],[cap,1],[2*cap-1,1],[2*cap,2],[grid-1,2]])
  assert.equal(sampleChoice([1,1,14],u),k);
for(const bad of [-1,grid,.5,NaN])assert.throws(()=>sampleChoice([1,1,14],bad));
for(const bad of [[1,1,13],[1,1.1,13.9],[-1,2,15],[16,0]])assert.throws(()=>sampleChoice(bad,1));
for(const bad of [path(['0000',.5]),path(['0000',2],['1111',-1]),path(['0000',NaN]),new Float64Array(4)])
  assert.throws(()=>evaluateAcquisition(bad,0,0));
assert.throws(()=>evaluateAcquisition(law,0,2));
console.log('Signal, redundant labels, symmetry, zero net, sampling boundaries and invalid laws verified');
