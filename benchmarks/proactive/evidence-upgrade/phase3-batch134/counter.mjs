// Enumerate the native channel before testing the new implementation.
import {fileActionDistribution as law,FILE_ACTION_GRID as grid} from '../../../../src/runtime/file-action-sampling.ts';
import assert from 'node:assert/strict';
const ordered=['s0','s1'];
const H=law(ordered,'s0').probabilities.s0,L=law(ordered,'s1').probabilities.s0;
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-12);
const cells=[[false,false],[false,true],[true,false],[true,true]];
const uniform=cells.map(()=>.25);
const posterior=(p,k)=>p.map((x,i)=>x*k[i]/p.reduce((s,w,j)=>s+w*k[j],0));
// Inspect left, end up verifying right, right failed. A learner retaining
// only the chosen label assigns 1/2 to a successful left. The action
// itself strongly selects against such a left.
const naive=posterior(uniform,[1,0,1,0]);
const exact=posterior(uniform,[1-L,0,1-H,0]);
near(naive[2],.5);near(exact[2],.05);
assert.ok(naive[2]-exact[2]>.44);
const ambiguous=cells.filter(y=>!y[1]&&grid-1>=grid*(y[0]?H:L));
assert.equal(ambiguous.length,2);
console.log('hidden inspection pass',naive[2],exact[2],'ambiguous',ambiguous.length);

const {memoryWrite}=await import('../../../../src/runtime/file-paired-memory.ts');
for(const first of [0,1])for(const labels of cells)for(const draw of [0,L*grid-1,L*grid,H*grid-1,H*grid,grid-1]){
  const other=draw>=(labels[first]?H:L)*grid;
  const base={mode:'compact',first,draw:0,remaining:4,branches:[]};
  const picked=other?1-first:first;
  const r=memoryWrite(base,picked,labels[picked],draw);
  assert.equal(r.kind,!other?'same':draw>=grid*H?'write':'decoded');
  if(r.kind==='decoded')assert.equal(r.inferred,labels[first]);
  if(other&&draw>=grid*H){
    assert.equal(memoryWrite({...base,remaining:0},picked,labels[picked],draw).kind,'omit');
    assert.equal(memoryWrite({...base,mode:'decode'},picked,labels[picked],draw).kind,'omit');
  }
}
assert.throws(()=>memoryWrite({first:0,mode:'compact',remaining:4,draw:0},1,false,grid));
assert.throws(()=>memoryWrite({first:0,mode:'compact',remaining:4,draw:0},1,true,0));
console.log('grid endpoints, both roles and exact aliases checked');
