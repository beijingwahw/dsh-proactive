import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { twoDateValues,allocateHistory,historyValue } from '../../../../src/runtime/file-inspection-history-value.ts';

const tests=JSON.parse(execFileSync('python',['-B',fileURLToPath(new URL('counter.py',import.meta.url))]));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' vs '+b);
for(const {rows,values,perfect,archive} of tests.slice(0,4)){
  const paths=rows.slice(0,2).map(q=>q.map((x,i)=>rows[i].map(y=>x*y/2)));
  const t=paths[0].map((row,j)=>row.map((x,k)=>x+paths[1][j][k]));
  twoDateValues(t).forEach((x,i)=>close(x,values[i]));
  const best=paths.reduce((v,m)=>v+Math.max(...twoDateValues(m).slice(0,2)),0);
  close(best,perfect);
  close(best-.4,archive);
}
const one=z=>[0,1,2,3].map(x=>Number(z===x));
const prior={cells:[one(2),one(2)],chains:[[1,0,1,3].map(one),[2,1,3,0].map(one)],hazard:0,corpus:'a'.repeat(64)};
const history=[{role:0,hit:true,disclosed:false},{role:1,hit:true,disclosed:null}];
const r=allocateHistory(prior,[history]);
assert.equal(r.choice,'archive');
assert.deepEqual(r.question.first,[0,0]);
assert.deepEqual(r.question.continuation,[[1,null,1,null],[0,null,0,null]]);
assert.equal(r.question.index,1);
assert.equal(r.question.role,0);
const q=r.proposals[0];
q.values.forEach((x,i)=>close(x,tests[4].values[i]));
close(q.upper,tests[4].archive);
close(q.best,q.upper);
close(q.offers[0].probability,.5);
const resolved=historyValue(prior,[history[0],{...history[1],disclosed:true}]);
assert.equal(resolved.best,null);
assert.ok(resolved.excluded);
assert.throws(()=>historyValue(prior,[{role:0,hit:false,disclosed:null}]));
assert.throws(()=>historyValue(prior,[]));
assert.throws(()=>allocateHistory(prior,[history,history.slice(1)]));
assert.throws(()=>twoDateValues([[NaN]]));
console.log('Independent rational values and live-to-archive reversal checked.',r.archive,r.live);
