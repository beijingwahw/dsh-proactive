// Exploratory. Telescope the extra action labels revealed at paid windows.
// The input revisions, action draws, inspection schedule and prices stay fixed.
// The next decisions receive their own resulting feedback in each rollout.
import {cases,paths,simulate,drawsFor} from './replay.mjs';
import {writeFileSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const url=new URL('./credit.json',import.meta.url);
const sum=(rows,k)=>rows.reduce((s,r)=>s+r[k],0);
function decompose(i,coins,draws,native){
  const cache=new Map();
  function run(mask){
    if(!cache.has(mask))cache.set(mask,simulate(i,'transfer',coins,draws,false,mask));
    return cache.get(mask);
  }
  const full=run(65535),masked=run(0);
  if(native){
    for(const [policy,a] of [['transfer',full],['masked',masked]]){
      assert.deepEqual(a.trace,paths[i].scores[policy].path.slice(32));
      assert.equal(a.unpaid,paths[i].scores[policy].eval.unpaidGoals);
    }
  }else assert.deepEqual(masked.trace,simulate(i,'masked',coins,draws).trace);
  const events=[];
  for(let t=0;t<64;t++){
    if(!full.trace[t][5])continue;
    assert.equal(t%4,cases[i].phase);
    const bit=1<<(t>>2);
    const before=run(bit-1),after=run(2*bit-1);
    const without=run(65535-bit),rest=run(65536-2*bit),withCurrent=run(65536-bit);
    const record={t,role:full.trace[t][2],hit:full.trace[t][3]};
    for(const [field,a,b] of [['forward',after,before],['backward',withCurrent,rest],['dropOne',full,without]]){
      assert.deepEqual(a.trace.slice(0,t+1),b.trace.slice(0,t+1));
      for(let j=t+1;j<64;j++)if(a.trace[j][1])assert.deepEqual(a.trace[j],b.trace[j]);
      record[field]=a.unpaid-b.unpaid;
      assert.equal(record[field],a.hits-b.hits);
    }
    record.changed=full.trace.filter((r,j)=>r[0]!==without.trace[j][0]).length;
    record.first=full.trace.findIndex((r,j)=>r[0]!==without.trace[j][0]);
    record.debits=full.charges-without.charges;
    assert.ok(record.first===-1||record.first>t);
    events.push(record);
  }
  const gain=full.unpaid-masked.unpaid;
  assert.equal(gain,sum(events,'forward'));
  assert.equal(gain,sum(events,'backward'));
  return {key:paths[i].key,source:paths[i].source,events,gain,logicalNet:10.5*gain};
}
function summarize(rows){
  const events=rows.flatMap(r=>r.events);
  const effect=k=>({sum:sum(events,k),positive:events.filter(e=>e[k]>0).length,
    negative:events.filter(e=>e[k]<0).length,tie:events.filter(e=>e[k]===0).length});
  return {events:events.length,designs:rows.length,changed:events.filter(r=>r.changed).length,
    logicalNet:sum(rows,'logicalNet'),gain:sum(rows,'gain'),forward:effect('forward'),
    backward:effect('backward'),dropOne:effect('dropOne'),
    orderSensitive:events.filter(r=>r.forward!==r.backward).length};
}
const native=cases.map((c,i)=>decompose(i,c.coins,c.draws.slice(32).map(d=>d[1]),true));
const simulation=[];
for(let r=0;r<64;r++){
  simulation.push(summarize(cases.map((c,i)=>{
    const {coins,draws}=drawsFor(r,i);
    return decompose(i,coins,draws,false);
  })));
}
const paired=JSON.parse(readFileSync(new URL('./sensitivity.json',import.meta.url)));
assert.equal(sum(simulation,'gain')/64,paired.transfer.masked.mean);
for(const [r,t] of paired.trials.entries())assert.equal(simulation[r].gain,t.transfer.unpaid-t.masked.unpaid);
const result={scope:'post hoc, fixed inspection schedule. Full minus masked. Drop-one effects need not add.',
  summary:summarize(native),native,simulation};
if(process.argv[2]==='--record')writeFileSync(url,JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(readFileSync(url)));
console.log(result.summary);
