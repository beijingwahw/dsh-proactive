import readline from 'node:readline';
import {lagForecast,lagSlate} from '../../../../src/runtime/release-review-lag.ts';
import {applyDeliveryForecast} from '../../../../src/runtime/release-review-delivery.ts';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';

for await (const line of readline.createInterface({input:process.stdin})) {
  const {at,upstream,candidates,facts,observations,history} = JSON.parse(line);
  const lag = lagForecast(upstream,candidates,facts);
  const names = candidates.map(c=>c.name);
  const predictions = Object.fromEntries(names.map(n=>[n,lag.candidates[n].probability]));
  predictions['@skip'] = 0;
  const plan = {chosen:'@skip',reason:'price',predictions};
  const delivery = applyDeliveryForecast(plan,names,observations,true,true,.25);
  const past = history.map(r=>({...r,lagSlate:lagSlate(r.version,r.candidates)}));
  const result = allocateReview({periodWeeks:8,maxReads:2,allocation:'delivery-lag-info'},at,past[0]?.at??at,
    upstream,.25,plan,facts,past,lag);
  process.stdout.write(JSON.stringify({chosen:result.chosen,reason:result.reason,predictions,lag,delivery,
    allocation:result.allocation,information:result.information})+'\n');
}
