import {createInterface} from 'node:readline';
import {selectTransportReview} from '../../../../src/runtime/transported-release-review.ts';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';
import {applyDeliveryForecast} from '../../../../src/runtime/release-review-delivery.ts';

function fields(obj,names) {
  if (!obj || Object.keys(obj).length!==names.length || names.some(n=>!Object.hasOwn(obj,n))) throw Error('invalid branch observation');
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  const q=JSON.parse(line);
  fields(q,['at','upstream','candidates','facts','observations','past']);
  for (const c of q.candidates) fields(c,['name','version']);
  const paid=new Map();
  for(const r of q.past) {
    fields(r,['id','at','version','chosen','predictions','chosenVersion']);
    if (r.at>=q.at || paid.has(r.id)) throw Error('invalid decision prefix');
    paid.set(r.id,r);
  }
  for(const f of q.facts) {
    fields(f,['receipt','consumer','consumerVersion','upstream','range','hit','evaluation']);
    const source=paid.get(f.receipt);
    if (!source || source.chosen!==f.consumer || source.chosenVersion!==f.consumerVersion || source.version!==f.upstream)
      throw Error('target evidence not bound to purchased version');
  }
  for(const o of q.observations) {
    fields(o,['receipt','consumer','retrieved','adjudicable']);
    if (!paid.has(o.receipt) || paid.get(o.receipt).chosen!==o.consumer || o.consumer==='@skip') throw Error('no paid delivery');
  }
  const forecast=selectTransportReview({candidates:q.candidates,version:q.upstream,evaluation:true},q.facts,{arm:'range-major',price:.25});
  const delivery=applyDeliveryForecast(forecast,q.candidates.map(c=>c.name),q.observations,true,true,.25);
  const result=allocateReview({periodWeeks:8,maxReads:2,allocation:'delivery-major'},q.at,q.past[0]?.at??q.at,
    q.upstream,.25,forecast,q.facts,q.past);
  process.stdout.write(JSON.stringify({choice:result.chosen,predictions:forecast.predictions,delivery,
    available:result.allocation.available,scope:forecast.scope})+'\n');
}
