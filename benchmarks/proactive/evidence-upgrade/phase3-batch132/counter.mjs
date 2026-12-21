// Both files decline together. Only the formerly good first file is
// observed. The second role has not demonstrated any advantage.
import assert from 'node:assert/strict';
import {RetentionFilter} from '../../../../src/runtime/file-paired-retention.ts';
const worlds=[];
for(let x=1;x<10;x+=2)for(let y=1;y<10;y+=2)for(let r=0;r<3;r++){
  const p=r===0?Math.max(x+y-10,0)*10:r===1?x*y:Math.min(x,y)*10;
  const b=x*y+3*p;
  worlds.push([400-40*x-40*y+b,40*y-b,40*x-b,b].map(n=>n/400));
}
const prior=worlds.map((_,j)=>.1/75+.9*Number(j===70));
const model=new RetentionFilter('adapt',worlds,prior);
const anchor=model.plan(0,null).joint;
assert.ok(anchor[2]>anchor[1]);
for(let i=0;i<8;i++)model.observe([false,null]);
const proposal=model.plan(0,null);
assert.equal(proposal.preferred,1);
console.log('after eight incomplete negatives',anchor,proposal.joint);
const {Orientation,rankRoles}=await import('../../../../src/runtime/file-paired-ranking.ts');
const filter=new Orientation(anchor,false);
const before=filter.snapshot();
for(const y of [[false,null],[null,true],[false,false],[true,true],[null,null]])
  assert.equal(filter.observe(y),null);
assert.deepEqual(filter.snapshot(),before);
assert.equal(rankRoles('guard',proposal,filter).preferred,0);
for(let i=0;i<4;i++)assert.equal(filter.observe([false,true]),1);
assert.equal(rankRoles('guard',proposal,filter).preferred,1);
assert.equal(rankRoles('guard',{...proposal,joint:anchor,preferred:0},filter).preferred,0);
for(let i=0;i<6;i++)assert.equal(filter.observe([true,false]),0);
assert.equal(rankRoles('guard',proposal,filter).preferred,0);
console.log('shared drift, reversal and recovery passed');
