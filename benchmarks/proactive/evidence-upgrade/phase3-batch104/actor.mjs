import readline from 'node:readline';
import {lagForecast} from '../../../../src/runtime/release-review-lag.ts';
import {discoverRevision,pinForecast} from '../../../../src/runtime/release-review-pin.ts';
import {applyDeliveryForecast} from '../../../../src/runtime/release-review-delivery.ts';
import {allocateReview} from '../../../../src/runtime/release-review-allocation.ts';

for await (const line of readline.createInterface({input:process.stdin})) {
  const {at,upstream,candidates,facts,pinFacts,observations,history} = JSON.parse(line);
  const names = candidates.map(c=>c.name);
  const lag = lagForecast(upstream,candidates,facts);
  const probabilities = Object.fromEntries(names.map(n=>[n,lag.candidates[n].probability]));
  const pin = pinForecast(upstream,candidates,pinFacts,probabilities);
  const predictions = Object.fromEntries(names.map(n=>[n,pin.candidates[n].conditionalHit]));
  predictions['@skip'] = 0;
  const plan = {chosen:'@skip',reason:'price',predictions};
  const delivery = applyDeliveryForecast(plan,names,observations,true,true,.25);
  const result = allocateReview({periodWeeks:8,maxReads:2,allocation:'delivery-pin-probe'},at,history[0]?.at??at,
    upstream,.25,plan,facts,history,lag);
  const committed = new Map();
  for (const r of history) if (r.chosen !== '@skip' && !committed.has(r.chosen)) committed.set(r.chosen,r.id);
  const discovery = discoverRevision(upstream,candidates,committed,result.allocation.available,result.chosen);
  process.stdout.write(JSON.stringify({choice:discovery.probe??result.chosen,lag,pin,discovery,predictions,delivery,allocation:result.allocation})+'\n');
}
