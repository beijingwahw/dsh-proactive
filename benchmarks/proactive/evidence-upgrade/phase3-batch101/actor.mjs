import {createInterface} from 'node:readline';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';
import {applyDeliveryForecast} from '../../../../src/runtime/release-review-delivery.ts';

function fields(row,keys) {
  if (!row || Object.keys(row).length!==keys.length || keys.some(k=>!Object.hasOwn(row,k))) throw Error('unexpected branch inputs');
}
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const query=JSON.parse(line);
  fields(query,['at','upstream','candidates','facts','observations','past']);
  for (const c of query.candidates) fields(c,['name','version']);
  for (const f of query.facts) fields(f,['receipt','consumer','upstream','range','hit','evaluation']);
  for (const d of query.observations) fields(d,['receipt','consumer','retrieved','adjudicable']);
  const purchases=new Map();
  for (const r of query.past) {
    fields(r,['id','at','version','chosen','predictions']);
    if(r.at>=query.at || purchases.has(r.id)) throw Error('invalid historical decision');
    purchases.set(r.id,r.chosen);
  }
  for (const source of [...query.facts,...query.observations]) {
    if (purchases.get(source.receipt)!==source.consumer || source.consumer==='@skip') throw Error('no paid source');
  }
  const plan=selectTransportReview({candidates:query.candidates,version:query.upstream,evaluation:true},query.facts,{arm:'range',price:.25});
  const delivery=applyDeliveryForecast(plan,query.candidates.map(c=>c.name),query.observations,true,true,.25);
  const allocated=allocateReview({periodWeeks:8,maxReads:2,allocation:'delivery'},query.at,query.past[0]?.at??query.at,
    query.upstream,.25,plan,query.facts,query.past);
  process.stdout.write(JSON.stringify({choice:allocated.chosen,predictions:plan.predictions,delivery,available:allocated.allocation.available})+'\n');
}
