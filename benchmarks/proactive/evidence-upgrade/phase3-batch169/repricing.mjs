// Post-hoc revaluation of the original evidence. Never edit frozen traces.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { OptionInspection } from '../../../../src/runtime/file-inspection-option-controller.ts';
import { FILE_INFORMATION_COST } from '../../../../src/runtime/file-change-contract.ts';

const raw=(name)=>readFileSync(new URL('../phase3-batch168/'+name,import.meta.url));
const protocol=JSON.parse(raw('protocol.json'));
const primary='delay-reconcile';
assert.match(protocol.primary,/Delayed reconcile minus unpaid/);
assert.equal(protocol.costs.read,FILE_INFORMATION_COST);
const results=JSON.parse(raw('native.json')).pooled;
const deltas=Object.fromEntries(['logical','net','late','integrated'].map(k=>
  [k,Number((results[primary][k]-results.unpaid[k]).toFixed(8))]));
let offers=0,changed=0,best=-Infinity,stable=0;
for (let i=0;i<4;i++) for (const use of ['both','learn','reconcile']) {
  const t=JSON.parse(gunzipSync(raw('delayed/traces/'+i+'-delay-'+use+'.json.gz')));
  const {cells,weights}=t.audit.spec;
  const model=new OptionInspection(use,t.protocol,t.cfg.streams,cells,weights);
  for (const day of t.days.slice(64)) {
    const before=day.request, after=model.offer();
    const a=before.alternatives;
    if (a) {
      const gain=a.p*a.pass.bids[a.pass.choice]+(1-a.p)*a.fail.bids[a.fail.choice]-
        before.bids[before.stop]-protocol.costs.read;
      const corrected=after.alternatives.certificate;
      assert.ok(Math.abs(corrected.lowerValue-gain)<1e-10);
      assert.ok(Math.abs(a.certificate.lowerValue+3.6-gain)<1e-10);
      assert.equal(corrected.decision,gain>1e-10?'query-now':'wait');
      offers++;
      stable+=Number(corrected.actionStable);
      best=Math.max(best,gain);
    } else assert.equal(after.alternatives,null);
    changed+=Number(!!before.next!==!!after.next);
    // Without a common history, the old factual suffix would be inadmissible.
    assert.deepEqual(after.next,before.next);
    assert.deepEqual(after.probabilities,before.probabilities);
    assert.equal(day.witness,null);
    const {plan}=JSON.parse(day.admission);
    const {decision,authorization,quotes}=model.admit(plan.coin);
    assert.deepEqual(decision,plan.decision);
    assert.deepEqual(authorization,plan.authorization);
    assert.deepEqual(quotes,plan.quotes);
    const state=model.settle(day.windows.map(w=>w.fact));
    assert.deepEqual(state.bound,day.state.bound);
    assert.equal(state.weights,day.state.weights);
  }
}
assert.equal(changed,0);
assert.equal(offers,153);
console.log(JSON.stringify({postHoc:true,primary,reference:'unpaid',deltas,
  passes:Object.values(deltas).every(x=>x>1e-9),offers,changed,stable,best},null,2));
