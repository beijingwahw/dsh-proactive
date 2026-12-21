// Post-hoc exact telescoping decomposition, including changed later reads.
import {cases,paths,simulate,drawsFor,read} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';

const trials=JSON.parse(read('./sensitivity.json')).trials;
const forks=JSON.parse(read('./contrast.json')).rows;
const support=JSON.parse(read('./support.json')).events;
const entries=new Map(support.map(e=>[e.context.id,e]));
const grid=2**48;
const record=process.argv[2]==='--record';
assert.ok(process.argv.length===(record?3:2));
assert.throws(()=>simulate(0,'masked',[],[],false,{blocks:1}));
function delta(x,y){
  assert.equal(x.length,y.length);
  let immediate=0,unpaid=0,reads=0;
  for(const [i,z] of x.entries()){
    const d=z[3]-y[i][3];
    if(i%4===0)immediate+=d;
    else unpaid+=d;
    reads+=z[1]-y[i][1];
  }
  return {immediate,unpaid,reads};
}
function aggregate(rows){
  const out={immediate:0,unpaid:0,reads:0};
  for(const x of rows)for(const k of Object.keys(out))out[k]+=x[k];
  return out;
}
function contrast(i,k,coins,draws,native){
  const run=b=>simulate(i,k,coins,draws,false,{blocks:b});
  const base=run(0),end=run(4);
  if(native){
    assert.deepEqual(end.trace,paths[i].scores.horizon.path.slice(32));
    assert.deepEqual(base.trace,paths[i].scores[k].path.slice(32));
  }
  let prev=base;
  const events=[];
  for(let j=0;j<4;j++){
    const t=16*j,x=j===3?end:run(j+1);
    assert.deepEqual(prev.trace.slice(0,t),end.trace.slice(0,t));
    assert.deepEqual(x.trace.slice(0,t+16),end.trace.slice(0,t+16));
    const current=delta(x.trace.slice(t,t+16),prev.trace.slice(t,t+16));
    const rest=delta(x.trace.slice(t+16),prev.trace.slice(t+16));
    const choice=z=>z[1]?1+z[0]:0;
    const left=choice(x.trace[t]),right=choice(prev.trace[t]);
    if(left===right)assert.deepEqual(prev.trace,x.trace);
    if(native){
      const f=forks[4*i+j];
      assert.equal(f.key,paths[i].key);
      const probs=entries.get(f.decision).targets[k];
      const uniform=coins[4*j]/grid;
      assert.equal(right,uniform<probs[0]?0:uniform<probs[0]+probs[1]?1:2);
      assert.equal(left,f.chosen);
      const pick=b=>f.paths[b];
      for(const [trajectory,idx] of [[x,left],[prev,right]])
        assert.deepEqual(trajectory.trace.slice(t,t+16).map(z=>z.slice(0,4)),pick(idx));
    }
    if(left!==right){
      const near=delta(x.trace.slice(t,t+4),prev.trace.slice(t,t+4));
      const tail=delta(x.trace.slice(t+4,t+16),prev.trace.slice(t+4,t+16));
      assert.deepEqual(aggregate([near,tail]),current);
      events.push({t:t+32,left,right,near,tail,current,rest});
    }
    prev=x;
  }
  const total=delta(end.trace,base.trace);
  assert.deepEqual(aggregate(events.flatMap(e=>[e.current,e.rest])),total);
  return {key:paths[i].key,events,total};
}
function pair(k,rep){
  const rows=cases.map((c,i)=>{
    const {coins,draws}=rep<0?{coins:c.coins,draws:c.draws.slice(32).map(x=>x[1])}:drawsFor(rep,i);
    return contrast(i,k,coins,draws,rep<0);
  });
  const events=rows.flatMap(r=>r.events);
  const current=aggregate(events.map(e=>e.current)),rest=aggregate(events.map(e=>e.rest)),total=aggregate(rows.map(r=>r.total));
  assert.deepEqual(aggregate([current,rest]),total);
  if(rep>=0){
    const t=trials[rep];
    assert.equal(total.unpaid,t.horizon.unpaid-t[k].unpaid);
    assert.equal(total.immediate+total.unpaid,t.horizon.hits-t[k].hits);
    assert.equal(total.reads,t.horizon.reads-t[k].reads);
  }
  return {changes:events.length,near:aggregate(events.map(e=>e.near)),tail:aggregate(events.map(e=>e.tail)),current,rest,total,...(rep<0?{rows}:{})};
}
const result={scope:'Ordered prefix substitutions. Later decisions follow the comparator from their own states. Values are order dependent.'};
for(const k of ['impact','short']){
  const native=pair(k,-1);
  const redraws=trials.map((_,j)=>pair(k,j));
  const summary={};
  for(const key of ['near','tail','current','rest','total']){
    const s=aggregate(redraws.map(r=>r[key]));
    summary[key]=Object.fromEntries(Object.entries(s).map(([k,v])=>[k,v/trials.length]));
  }
  result[k]={native,summary,redraws};
  console.log(k,native.changes,native.current,native.rest,native.total,summary);
}
if(record)writeFileSync(new URL('./suffix.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./suffix.json')));
