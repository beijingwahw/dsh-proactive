import assert from 'node:assert/strict';
import {instance,grid,cells} from './instance.mjs';
import {planPairRead} from '../../../../src/runtime/file-pair-transfer.ts';

const cfg={tenantId:'control',series:'trial',contract:'fixed-equal-or-opposite.v1',firstAt:10000,scopes:['s0','s1']};
const first=planPairRead(cfg,[],10000);
assert.equal(first.enable,true);
async function sample(values,draw=grid/2,enable=true,tenant=cfg.tenantId,index=0) {
  return (await instance(tenant,cfg.series,index,enable,draw,values,d=>d)).result;
}
const joint=await sample([1500,1500]);
const opposite=await sample([1500,500]);
const same=await sample([500,500]);
const hidden=await sample([500,1500]);
const forced=await sample([500,1500],cells[2][0]);
const skipped=await sample([1500,1500],grid/2,false);
const next=(...items)=>planPairRead(cfg,items,10000+3000*items.length);
assert.equal(next(joint).enable,false);
assert.equal(next(opposite).enable,true);
assert.deepEqual(next(same),next(hidden));
assert.equal(next(same).relation,'unknown'); // only one label recovered
assert.equal(next(skipped).relation,'unknown');
assert.equal(next(forced).relation,'opposite');
assert.equal(next(joint).sourceIds.length,2);
assert.equal(next(joint).targetId,'trial-1');
const miss=await sample([1500,500],grid/2,true,cfg.tenantId,1);
assert.equal(next(joint,miss).relation,'conflict');
assert.equal(next(joint,miss).enable,false);
assert.throws(()=>next(joint,joint));
assert.throws(()=>planPairRead(cfg,[joint],12999));
assert.throws(()=>planPairRead(cfg,[joint],19000));
assert.throws(()=>planPairRead({...cfg,scopes:['s1','s0']},[joint],13000));
assert.throws(()=>planPairRead({...cfg,series:'other'},[joint],13000));
assert.throws(()=>planPairRead({...cfg,tenantId:'other'},[joint],13000));
assert.throws(()=>planPairRead({...cfg,contract:'assumed-independent'},[],10000));
assert.throws(()=>planPairRead(cfg,[{snapshot:()=>joint.snapshot()}],13000));
console.log('paired transfer and boundaries passed');
