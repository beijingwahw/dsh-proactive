import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {isYieldArm,planRevisionYield} from '../../../../src/runtime/revision-yield.ts';

const read=name=>fs.readFileSync(new URL(name,import.meta.url));
const protocol=JSON.parse(read('./protocol.json'));
const key=ref=>JSON.stringify([ref.name,ref.version,ref.integrity,ref.digest]);
let captures=0;
for(const {id} of protocol.panels){
  for(const arm of protocol.arms.filter(isYieldArm)){
    const {records,modelUpdates}=JSON.parse(gunzipSync(read('./runs/'+id+'-'+arm+'.json.gz')));
    const journal=[];
    let uses=0;
    for(const [i,row] of records.entries()){
      const d=row.advance.decision;
      const p=planRevisionYield(JSON.parse(JSON.stringify(journal)),{
        index:i,train:protocol.train,ref:key(d.context.ref),horizon:d.context.horizon,
        readCost:protocol.readCost,waitPremium:protocol.coldPremium},arm);
      assert.deepEqual(p,d.context.forecast);
      assert.equal(p.demandWithin,d.predictions[d.chosenModel]);
      uses+=p.evidence.length;
      captures++;
      const offers=row.offers.map(step=>{
        let goal=null;
        if(step.goal){
          goal=JSON.parse(Buffer.from(step.goal.base64,'base64')).decision;
          assert.equal(goal,step.decision.id);
        }
        return {version:step.decision.context.version,goal};
      });
      journal.push({ref:key(d.context.ref),offers});
    }
    assert.equal(uses,modelUpdates);
  }
}
console.log(captures,'forecasts, delay costs and evidence lists reconstructed from completed prefixes');
