// Fix the failure of deterministic logs and the target before implementation.
import assert from 'node:assert/strict';
const payoff=(first,second)=>first===0&&second===1?10.1:-.4;
const worlds=[[[0,1],[0,0]],[[0,1],[0,1]]];
const visible=w=>[w[0],w[1][0]];
assert.deepEqual(visible(worlds[0]),visible(worlds[1]));
assert.deepEqual(worlds.map(w=>payoff(...w[0])-payoff(...w[1])),[10.5,0]);
// At one eligible site, the unadjusted rescue estimate can put all its
// uncertainty on successes. Centering at 1/2 gives two errors of size 1/2.
for(const y of [0,1]){
  const estimates=[.5,.5+2*(y-.5)];
  assert.equal((estimates[0]+estimates[1])/2,y);
  assert.ok(estimates.every(x=>Math.abs(x-y)===.5));
}
// Same immediate actions, opposite later optima. One source is discordant
// despite matching the other on every observed reference failure.
const pairs=[[0,1],[0,0]];
assert.deepEqual(pairs.map(p=>p[0]),[0,0]);
assert.equal(payoff(...pairs[0])-payoff(...pairs[1]),10.5);
console.log('Identical visible histories admit distinct utility. Centered binary error checked.');
