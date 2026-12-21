import {instance,cells,grid} from './instance.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const signs=[];
for(const pair of [[1500,1500],[1500,500]]){
 const {row:r}=await instance('mechanism',randomUUID(),0,true,grid/2,pair,()=>null);
 const q=r.information.decision;
 signs.push({offer:q.context.predictedGain,read:q.chosenModel,act:r.decision.chosenModel,hit:r.verdict.goalAchieved,net:r.verdict.netValue});
}
console.log(JSON.stringify(signs));
assert.deepEqual(signs[0].offer,signs[1].offer);
assert.equal(signs[0].hit,false);
assert.equal(signs[1].hit,true);
assert.equal(signs[0].net,-2.6);
assert.equal(signs[1].net,7.9);
