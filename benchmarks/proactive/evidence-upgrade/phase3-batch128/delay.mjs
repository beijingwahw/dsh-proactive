// Post hoc marginal interventions. First n purchases use the planner,
// every later purchase uses the fair order. Expand n from 0 to 16.
import {simulate,cases,paths,drawsFor,read} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const {trials}=JSON.parse(read('./sensitivity.json'));
function empty(){return {read:0,next:0,sameBlock:0,future:0,total:0,unpaid:0,changed:0};}
function add(a,b){for(const k of Object.keys(a))a[k]+=b[k];}
function decompose(i,coins,draws,keep){
  let prev=simulate(i,'value',coins,draws,false,0);
  const start=prev;
  const result=empty(),events=[];
  for(let g=0;g<16;g++){
    const z=4*g;
    // A changed cutoff alone cannot affect later states unless the
    // realized order differs at this purchase.
    if(coins[g]<3*2**45||coins[g]>=5*2**45)continue;
    const next=simulate(i,'value',coins,draws,false,g+1);
    assert.deepEqual(prev.rows.slice(0,z),next.rows.slice(0,z));
    if(prev.rows[z][0]!==next.rows[z][0]){
      const amounts=empty();
      amounts.changed=1;
      const differences=[];
      for(let j=z;j<64;j++){
        const delta=next.rows[j][3]-prev.rows[j][3];
        if(delta)differences.push([32+j,delta]);
        amounts[j===z?'read':j===z+1?'next':j<z+4?'sameBlock':'future']+=delta;
        if(j%4)amounts.unpaid+=delta;
        amounts.total+=delta;
      }
      add(result,amounts);
      if(keep)events.push({window:32+z,differences,...amounts});
    }else assert.deepEqual(prev.rows,next.rows);
    prev=next;
  }
  const final=simulate(i,'value',coins,draws,false,16);
  assert.deepEqual(prev.rows,final.rows);
  assert.equal(result.total,final.hits-start.hits);
  assert.equal(result.unpaid,final.unpaid-start.unpaid);
  if(keep){
    assert.deepEqual(start.rows,paths[i].scores.fair.path.slice(32));
    assert.deepEqual(final.rows,paths[i].scores.value.path.slice(32));
  }
  return {key:cases[i].key,result,events};
}
const original=cases.map((c,i)=>decompose(i,c.coins,c.draws.slice(32).map(x=>x[1]),true));
const initial=empty();
for(const o of original)add(initial,o.result);
const averages=empty();
const runs=trials.map((trial,n)=>{
  const result=empty();
  for(const [i] of cases.entries()){
    const {coins,draws}=drawsFor(n,i);
    add(result,decompose(i,coins,draws,false).result);
  }
  assert.equal(result.total,trial.value.hits-trial.fair.hits);
  assert.equal(result.unpaid,trial.value.unpaid-trial.fair.unpaid);
  add(averages,result);
  return result;
});
for(const k of Object.keys(averages))averages[k]/=runs.length;
const out={postHoc:true,order:'earliest first',initial,averages,original,runs};
if(process.argv[2]==='--record')writeFileSync(new URL('./delay.json',import.meta.url),JSON.stringify(out,null,2),{flag:'wx'});
else assert.deepEqual(out,JSON.parse(read('./delay.json')));
console.log({initial,averages});
