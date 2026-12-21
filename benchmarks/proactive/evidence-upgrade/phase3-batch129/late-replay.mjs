import assert from 'node:assert/strict';
import {Starts} from './starts.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {simulate,drawsFor,cases,paths} from './replay.mjs';

const m=new Starts(),all=[];
for(let i=0;i<=64;i++){
  let direct=0;
  for(let s=0;s<64;s+=4)for(let j=0;j<3;j++){
    direct+=all.slice(s).reduce((x,v)=>x*v[j],1)/48;
  }
  assert.ok(Math.abs(m.capital()-direct)<1e-12*Math.max(1,direct));
  if(i===64)break;
  const v=createHash('sha256').update('starts-'+i).digest();
  const factors=[0,1,2].map(j=>v[j]/128+.01);
  all.push(factors);
  m.take(factors);
}
assert.throws(()=>m.take([1,1,1]));
const totals={};
function tally(key,start,gate,frozen){
  const row=totals[key]??={paths:0,gain:0,base:0,gate:0,mixture:0,gateChanges:0,mixtureChanges:0};
  row.paths++;
  row.base+=frozen.unpaid;
  row.gate+=gate.unpaid;
  row.mixture+=start.unpaid;
  row.gateChanges+=gate.switches;
  row.mixtureChanges+=start.switches;
  row.gain+=start.unpaid-gate.unpaid;
}
for(let rep=-1;rep<256;rep++)for(const [i,c] of cases.entries()){
  const {coins,draws}=rep===-1?{coins:c.coins,draws:c.draws.slice(32).map(x=>x[1])}:drawsFor(rep,i);
  const gate=simulate(i,'gate',coins,draws,rep===-1);
  const frozen=simulate(i,'frozen',coins,draws,rep===-1);
  const start=simulate(i,'gate',coins,draws,false,new Starts());
  assert.equal(start.hits-gate.hits,start.unpaid-gate.unpaid);
  tally(rep===-1?'asCaptured':'resampled',start,gate,frozen);
  if(rep>=0)tally('source'+paths[i].source,start,gate,frozen);
}
const result={postHoc:true,synthetic:false,offline:true,totals};
const file=new URL('./late-replay.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(file,JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(readFileSync(file)));
console.log(totals);
