// Equal observable marginals can conceal opposite values of rescue.
import assert from 'node:assert/strict';
const p=[[.45,.05,.05,.45],[.05,.45,.45,.05]];
for(const q of p)assert.deepEqual([q[2]+q[3],q[1]+q[3]],[.5,.5]);
const {quoteInspection,selectInspection}=await import('../../../../src/runtime/file-inspection-allocation.ts');
const H=Math.floor(2**48*19/20)/2**48,L=Math.floor(2**48/20)/2**48,rate=10.5*(H-L);
const first=quoteInspection(p,[.5,.5],0);
const second=quoteInspection([[.24,.26,.26,.24]],[1],0);
assert.equal(first.net<second.net,true);
assert.equal(selectInspection([first,second],0,0).winner,1);
assert.equal(selectInspection([first,second],0,2).winner,0);
// Inspection can redirect only on a failed first and a middle draw.
// The two worlds then have conditional rescue probabilities .1 and .9.
assert.ok(Math.abs(first.redirect-.5*(H-L))<1e-12);
assert.ok(Math.abs(first.rescued-.41*rate+.4)<1e-12);
assert.ok(Math.abs(first.lost-.09*rate+.4)<1e-12);
assert.ok(Math.abs(first.afterMiss-.25*rate+.4)<1e-12);
assert.ok(Math.abs(selectInspection([first,second],0,2).options[0].future-2*first.redirect*.5*.15*rate)<1e-10);
assert.equal(selectInspection([first,first],1,0).winner,1);
assert.equal(selectInspection([first,first],1,0).options[1].rival,first.net);
const bad=quoteInspection([[.49,.01,.01,.49]],[1],0);
assert.equal(selectInspection([bad,bad],0,4).winner,null);
assert.throws(()=>quoteInspection(p,[0,0],0));
assert.throws(()=>quoteInspection(p,[.5,.5],-1));
assert.throws(()=>quoteInspection([[.51,.49,0,0]],[1],1));
assert.throws(()=>selectInspection([first],0,-1));
console.log('Same marginals, opposing joint outcomes, bounded lookahead and abstention verified.');
