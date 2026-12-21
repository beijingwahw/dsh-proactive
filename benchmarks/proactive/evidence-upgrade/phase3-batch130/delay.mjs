// Post hoc on registered exogenous sequences. Compare replacing each
// no-read by a paid observation in chronological order. Never add a
// purchase outside one of the registered slots. Future effects may cancel.
import {simulate,cases,paths,drawsFor,read} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const {trials}=JSON.parse(read('./sensitivity.json'));
const fields=['direct','next','laterGroup','futureSlot','futureUnpaid','total','unpaid',
  'wins','losses','zero','futurePositive','futureNegative','futureZero'];
const empty=()=>Object.fromEntries(fields.map(k=>[k,0]));
const add=(a,b)=>{for(const k of fields)a[k]+=b[k];};
function decompose(i,coins,draws,keep){
  const start=simulate(i,'adapt',coins,draws,false,0);
  let prev=start;
  const result=empty(),events=[];
  for(let g=0;g<16;g++){
    const z=g*4;
    const next=simulate(i,'adapt',coins,draws,false,g+1);
    const v=empty(),differences=[];
    for(let j=0;j<64;j++){
      const delta=next.rows[j][3]-prev.rows[j][3];
      if(j<z){assert.equal(delta,0);assert.equal(next.rows[j][0],prev.rows[j][0]);continue;}
      if(!delta)continue;
      if(keep)differences.push([32+j,delta]);
      v[j===z?'direct':j===z+1?'next':j<z+4?'laterGroup':j%4===0?'futureSlot':'futureUnpaid']+=delta;
      if(j%4)v.unpaid+=delta;
      v.total+=delta;
    }
    v[v.total>0?'wins':v.total<0?'losses':'zero']=1;
    v[v.unpaid>0?'futurePositive':v.unpaid<0?'futureNegative':'futureZero']=1;
    assert.equal(v.unpaid,next.unpaid-prev.unpaid);
    assert.equal(v.total,next.hits-prev.hits);
    assert.equal(v.total,v.unpaid+v.direct+v.futureSlot);
    add(result,v);
    if(keep)events.push({window:32+z,differences,...v});
    prev=next;
  }
  if(keep){
    assert.deepEqual(start.rows,paths[i].scores.noRead.path.slice(32));
    assert.deepEqual(prev.rows,paths[i].scores.adapt.path.slice(32));
  }
  return {key:cases[i].key,result,events};
}
const original=cases.map((c,i)=>decompose(i,c.coins,c.draws.slice(32).map(x=>x[1]),true));
const initial=empty(),means=empty();
for(const row of original)add(initial,row.result);
for(const [rep,t] of trials.entries()){
  const agg=empty();
  for(let i=0;i<cases.length;i++){
    const {coins,draws}=drawsFor(rep,i);
    add(agg,decompose(i,coins,draws,false).result);
  }
  assert.equal(agg.total,t.adapt.hits-t.noRead.hits);
  assert.equal(agg.unpaid,t.adapt.unpaid-t.noRead.unpaid);
  add(means,agg);
}
for(const k of fields)means[k]/=trials.length;
const data={postHoc:true,order:'chronological',trials:trials.length,initial,means,original};
const file=new URL('./delay.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(file,JSON.stringify(data,null,2),{flag:'wx'});
else assert.deepEqual(data,JSON.parse(read('./delay.json')));
console.log(initial,means);
