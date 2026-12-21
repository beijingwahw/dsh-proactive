import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {replayDeclaredRelease} from '../../../../scripts/lib/replay-declared-release.mjs';

// Synthetic mechanism test. Include both signs of the constructed association.
const here=path.dirname(fileURLToPath(import.meta.url));
const panel={consumer:'synthetic-consumer',provider:'synthetic-provider'};
const settings={train:3,evaluation:1,horizon:8,readsPerPhase:80,readCost:1,coldPremium:1};
const epoch=Date.UTC(2020,0,5),week=7*86400000;
const arms=['yield','public','prefetch','reactive'];
const scores={aligned:{},reversed:{}};
for(const supported of [true,false]){
  const data={blobs:{},rows:[]};
  for(let i=0;i<5;i++){
    const version='0.0.'+i;
    const dependencies=(i!==1 || supported)?{[panel.provider]:'^1.0.0'}:{};
    const bytes=Buffer.from(JSON.stringify({name:panel.consumer,version,dependencies}));
    const digest=createHash('sha256').update(bytes).digest('hex');
    data.blobs[digest]=bytes.toString('base64');
    data.rows.push({id:'week-'+i,cutoff:new Date(epoch+i*week).toISOString(),blobs:[digest],
      sources:[{name:panel.consumer,version,integrity:'synthetic-manifest-'+digest}]});
  }
  for(const arrives of [true,false]){
    const events=[{version:'1.0.1',at:epoch+week+1}];
    if(arrives)events.push({version:'1.0.2',at:epoch+3*week+1});
    for(const arm of arms){
      const r=await replayDeclaredRelease(panel,arm,data,events,settings,path.join(here,'actor.mjs'));
      assert.equal(r.records.length,4);
      const marker=r.records[1].offers[0];
      assert.equal(marker.decision.chosenModel,'read');
      assert.equal(Boolean(marker.goal),supported);
      const root=r.records[3], advance=root.advance;
      assert.deepEqual(advance.decision.candidates,['read','wait']);
      assert.equal(root.offers.length,Number(arrives));
      if(arm==='yield'||arm==='public'){
        const expected=(arm==='public' || supported) ? 0.55 : 0.44;
        assert.ok(Math.abs(advance.decision.context.forecast.oneWeek-expected)<1e-12);
        assert.equal(advance.decision.chosenModel,expected>.5?'read':'wait');
      }
      const purchases=[advance,...root.offers].filter(step=>step.lease);
      for(const step of purchases){
        const op=r.operations.records.find(v=>v.id===step.lease.operationId);
        assert.equal(op.state,'tool-completed');
        assert.equal(op.attempts[0].evidence,data.rows[3].blobs[0]);
        assert.equal(step.readBytes,Buffer.from(data.blobs[data.rows[3].blobs[0]],'base64').length);
      }
      if(arrives){
        const offer=root.offers[0],goal=JSON.parse(Buffer.from(offer.goal.base64,'base64'));
        assert.equal(goal.version,'1.0.2');assert.equal(goal.allowed,true);
        assert.equal(goal.decision,offer.decision.id);assert.equal(goal.source,purchases[0].decision.id);
        assert.equal(goal.operation,purchases[0].lease.operationId);
      }
      const cost=purchases.length+root.offers.filter(step=>step.lease).length;
      const group=scores[supported===arrives?'aligned':'reversed'];
      group[arm]=(group[arm]??0)+cost;
    }
  }
}
assert.deepEqual(scores,{aligned:{yield:1,public:2,prefetch:2,reactive:2},reversed:{yield:3,public:2,prefetch:2,reactive:2}});
console.log(JSON.stringify({synthetic:true,executions:16,costs:scores}));
