// Run: node --import tsx scripts/verify-observed-file-values.mjs
import assert from 'node:assert/strict';
import {chooseOptionalInformation} from '../src/runtime/file-dispatch-policy.ts';

// Independent enumeration in integer tenths and doubled half-counts. Each
// prospective read partitions the hidden cells into two observable branches.
const scopes = ['root', 'secondary'];
const grid = 2n ** 48n;
let tables = 0, tied = 0, declined = 0;
for (let n = 0; n <= 32; n++) {
  const windowIds = Array.from({length:n}, (_, i) => String(i));
  for (let a = 0; a <= n; a++) {
    for (let b = 0; b <= n - a; b++) {
      for (let c = 0; c <= n - a - b; c++) {
        const counts = [a,b,c,n-a-b-c];
        const masses = counts.map(x => 2*x+1);
        const total = 2*n+4;
        const changed = [masses[2]+masses[3], masses[1]+masses[3]];
        const prior = {root:changed[0]/total, secondary:changed[1]/total};
        const rootCells = (changed[0]>=changed[1]?19n:1n)*grid/20n;
        const law = {root:Number(rootCells)/Number(grid),secondary:Number(grid-rootCells)/Number(grid)};
        const utility = (hits, mass) => 125*hits-15*mass;
        const noRead = rootCells*BigInt(Math.max(0,utility(changed[0],total)))
          + (grid-rootCells)*BigInt(Math.max(0,utility(changed[1],total)));
        const table = {version:'joint-pair.v1',scopes,counts,windowIds};
        const decision = chooseOptionalInformation(prior,law,table,'observed-value','value',undefined,false);
        const gains = [];
        for (const bit of [2,1]) {
          let hits = 0, net = -4*total;
          for (const observed of [false,true]) {
            const kept = masses.map((m,cell) => Boolean(cell & bit) === observed ? m : 0);
            const mass = kept.reduce((sum,m)=>sum+m,0);
            const bestHits = Math.max(kept[2]+kept[3],kept[1]+kept[3]);
            if (utility(bestHits,mass)>0) {
              hits += bestHits;
              net += utility(bestHits,mass);
            }
          }
          const gain = BigInt(net)*grid-noRead;
          gains.push(gain);
          const key = bit===2?'inspect:root':'inspect:secondary';
          assert.equal(decision.predictions[key],hits/total);
          assert.ok(Math.abs(decision.predictedGain[key]-Number(gain)/Number(10n*BigInt(total)*grid))<1e-12);
        }
        const winner = gains[1]>gains[0]?1:0;
        const actual = gains[winner]>0n?'inspect:'+scopes[winner]:'none';
        assert.equal(decision.selected,actual,JSON.stringify(counts));
        assert.equal(decision.probabilities[actual],1);
        if (gains[1]===gains[0]) {
          assert.equal(decision.predictedGain['inspect:root'],decision.predictedGain['inspect:secondary']);
          tied++;
        }
        if (actual==='none') declined++;
        tables++;
      }
    }
  }
}
assert.equal(tables,58905);
console.log(JSON.stringify({tables,tied,declined}));

await import('./check-optional-file-dispatch.mjs');
