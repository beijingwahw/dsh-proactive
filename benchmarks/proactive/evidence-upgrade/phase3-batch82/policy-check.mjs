import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {WorldReadPolicy} from '../../../../src/runtime/world-read-policy.ts';
const week=604800000;
const frame=(index,horizon)=>({at:index*week,index,train:4,horizon,previousDemand:null,readCost:1,waitPremium:1});
const empty=new WorldReadPolicy('world');
assert.equal(empty.forecast(frame(0,1)).wantRead,false);
const deep=empty.forecast(frame(0,2));
assert.equal(deep.demandWithin,.625);
assert.equal(deep.waitCost,1.25);
assert.equal(deep.wantRead,true);
assert.equal(new WorldReadPolicy('shallow').forecast(frame(0,2)).wantRead,false);
const row={id:'original',week:0,start:0,end:week,previousDemand:null,demand:true,replaced:true};
empty.observe(row);
empty.observe({...row});
assert.throws(()=>empty.observe({...row,demand:false}));
assert.deepEqual(empty.forecast(frame(1,1)).evidence.pool,[0,0,0,1]);
assert.deepEqual(empty.forecast(frame(0,1)).evidence.pool,[0,0,0,0]);
assert.deepEqual(empty.forecast(frame(1,1)).evidence.sources,[['original','original']]);
assert.throws(()=>empty.observe({...row,id:'other'}));
assert.throws(()=>empty.observe({...row,id:'bad',week:1,start:week,end:2*week,demand:null}));
console.log('World-read semantic controls passed');

const read=name=>readFileSync(new URL(name,import.meta.url));
const protocol=JSON.parse(read('./protocol.json'));
let rebuilt=0;
for(const panel of protocol.panels){
  for(const arm of ['world','frozen','reset','shuffled','shallow','pooled']){
    const {records}=JSON.parse(gunzipSync(read('./runs/'+panel.id+'-'+arm+'.json.gz')));
    const journal=[];
    let previousDemand=null;
    for(let i=0;i<records.length;i++){
      const current=records[i].advance.decision;
      if(i>0){
        const prior=records[i-1].advance.decision;
        const demand=records[i-1].offers.length>0;
        if(prior.context.atRisk){
          journal.push({id:prior.id,week:i-1,start:prior.at,end:current.at,previousDemand,demand,
            replaced:prior.context.ref.digest!==current.context.ref.digest});
        }
        previousDemand=demand;
      }
      // A new instance has no accumulated state. Rehydrate it exclusively
      // from completed ledger evidence, including a duplicate tail delivery.
      const restored=new WorldReadPolicy(arm);
      const durablePrefix=JSON.parse(JSON.stringify(journal));
      for(const row of durablePrefix)restored.observe(row);
      if(durablePrefix.length)restored.observe(durablePrefix.at(-1));
      const prediction=restored.forecast({at:current.at,index:i,train:protocol.train,
        horizon:current.context.horizon,previousDemand,readCost:protocol.readCost,waitPremium:protocol.coldPremium});
      assert.deepEqual(prediction,current.context.forecast);
      assert.equal(prediction.demandWithin,current.predictions[current.chosenModel]);
      rebuilt++;
    }
  }
}
console.log(rebuilt,'fresh policy reconstructions matched the complete original decision-time forecast and provenance');
