// Independent dual check of the Python minimum sufficient sets.
// Every bad coalition must omit at least one element of a sufficient set.
// Enumerate hitting sets of the minimal bad complements, without doing
// the Boolean upper-set transform used by verify.py.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

function count(m){
  let n=0;
  for(;m;m&=m-1)n++;
  return n;
}
function certify(actions){
  const N=actions.length;
  assert.ok(N>=1&&N<=65536&&(N&(N-1))===0);
  const blockers=[];
  // Subsets precede their strict supersets in integer order.
  for(let b=1;b<N;b++){
    if(actions[N-1-b]!==actions[N-1]&&!blockers.some(q=>(b&q)===q))blockers.push(b);
  }
  let best=N-1;
  for(let m=0;m<N;m++){
    const n=count(m);
    if(n>count(best)||(n===count(best)&&m>=best))continue;
    if(blockers.every(q=>(m&q)!==0))best=m;
  }
  return best;
}

assert.equal(certify(['0']),0);
assert.equal(certify(['0','1','1','1']),1); // substitutes, choose earliest
assert.equal(certify(['1','0','0','1']),3); // matching endpoints are insufficient
assert.equal(certify(['0','0','0','1']),3);
assert.throws(()=>certify(['0','1','2']));

const read=name=>JSON.parse(readFileSync(new URL('./'+name+'.json',import.meta.url)));
const scores=read('scores');
assert.deepEqual(Object.keys(scores).sort(),[
  '138-transfer','139-adapt','139-calibrated','139-fixed','139-reserve','139-transfer'
]);
let checked=0;
for(const [name,score] of Object.entries(scores)){
  const {rows}=read(name);
  assert.equal(rows.length,score.series.length);
  let total=0;
  for(const [i,r] of rows.entries()){
    const e=score.series[i];
    assert.equal(r.key,e.key);
    const mask=certify(r.actions);
    assert.equal(mask,e.retained);
    assert.equal(count(mask),e.anchor);
    total+=count(mask);
    checked++;
  }
  assert.equal(total,score.summary.anchor);
}
assert.equal(checked,208);

// Real archive where single deletions declare all nine labels redundant.
const ex=read('139-adapt').rows.find(r=>r.key==='2ae019dbd5adfd06');
const last=ex.actions.at(-1);
assert.equal(ex.actions.length,512);
for(let j=0;j<9;j++)assert.equal(ex.actions[511-(1<<j)],last);
assert.equal(ex.hits[0],21);
assert.equal(ex.hits[511],22);
const changed=BigInt('0x'+last)^BigInt('0x'+ex.actions[0]);
assert.equal(changed.toString(2).split('1').length-1,10);
assert.equal(certify(ex.actions),12);
assert.deepEqual(ex.times.filter((_,j)=>12&(1<<j)),[23,27]);
for(let m=0;m<512;m++)if((m&12)===12)assert.equal(ex.actions[m],last);
console.log(checked,'minimal certificates verified, including all 128 supersets of the two-label witness');
