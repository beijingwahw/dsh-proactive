import assert from 'node:assert/strict';
import {PairedFileStream} from '../../../../src/runtime/file-paired-stream.ts';
import {chooseSlot, initialCalibration} from '../../../../src/runtime/file-paired-timing.ts';
const grid=2**48;
const cfg={rule:'paired-timing.v1',mode:'timed',scopes:['s0','s1'],tenantId:'paired',series:'bounds',
  firstAt:10000,when:Array(16).fill(0),coins:Array(16).fill(0)};
for(const patch of [{mode:'adapt'},{mode:'shuffle'},{coins:Array(15).fill(0)},{when:Array(17).fill(0)},
  {when:Array(16).fill(grid)},{when:Array(16)},{coins:Array(16).fill(-1)},{swaps:Array(96).fill(0)}]){
  assert.throws(()=>new PairedFileStream({...cfg,...patch}));
}
const today=[.25,.22,.28,.25], tomorrow=[.18,.12,.48,.22];
const q=()=>today.map(x=>tomorrow.map(y=>x*y));
const cal=initialCalibration();
const choose=()=>chooseSlot(cfg,32,0,today,0,cal,q);
const a=choose();
assert.equal(a.probability,7/8);
assert.equal(a.bin,0);
assert.ok(Math.abs(a.projection.future)<1e-12);
assert.ok(a.projection.baseline>0);
// Earlier validated reads in near-ties consistently failed to find the
// other role winning alone. Late still has its original calibration.
cal[0]={predicted:2,observed:0,count:12};
const b=choose();
assert.ok(b.advantage<0&&b.projection.baseline>0);
assert.equal(b.probability,1/8);
assert.equal(b.factors[1],1);
assert.equal(a.factors[0],1);
cfg.when[0]=grid/8;
assert.equal(choose().read,false);
cfg.when[0]--;
assert.equal(choose().read,true);
cfg.mode='raw';cfg.when[0]=grid/2;
assert.equal(choose().read,true);
assert.ok(Math.abs(choose().advantage-a.advantage)<1e-12);
// A label that perfectly anticipates tomorrow has real future utility.
// Observing only the primary label cannot reveal the second role on 00/01.
cfg.mode='timed';
const deterministic=[[0,0,.45,0],[0,.1,0,0],[0,0,0,.4],[.05,0,0,0]];
const p=deterministic.map(r=>r.reduce((x,y)=>x+y,0));
const v=chooseSlot(cfg,32,0,p,0,initialCalibration(),()=>deterministic);
assert.ok(v.projection.future>.05);
console.log('configuration, calibration flip, threshold boundaries, continuation',v.projection.future);
