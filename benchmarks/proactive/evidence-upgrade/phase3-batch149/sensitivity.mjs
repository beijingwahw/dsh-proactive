// Replay the entire series including training. No native CPU or latency claim.
import {DirectionMemory} from '../../../../src/runtime/file-paired-direction.ts';
import {fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),scores=read('scores'),prior=read('prior');
const hi=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
const seed='paired-direction.v1/all-draws',trials=64;
const compare=data.arms;
function replay(c,mode,orders,actions,flips,coins,expected) {
  const filter=new DirectionMemory(prior,mode);
  let hits=0,reads=0,later=0;
  const lo=2**48-1-hi;
  for(let i=0;i<96;i++){
    const a=filter.plan({order:i<32?orders[i]:0,coin:i>=32&&i%4===0?coins[(i-32)/4]:0});
    const extra=a.choice?c.values[i][a.first]<=1000:null;
    const k=a.first^Number(actions[i]>=(extra===false?lo:hi));
    const hit=c.values[i][k]<=1000;
    filter.settle(k,hit,extra,flips[i]);
    if(expected)assert.deepEqual(expected.path[i].slice(0,4),[a.choice,a.first,k,Number(hit)]);
    if(i>=32&&hit){hits++;if(i%4)later++;}
    if(a.choice)reads++;
  }
  if(expected){
    assert.equal(hits,expected.hits);
    assert.equal(later,expected.later);
    assert.equal(reads,expected.reads);
  }
  return {hits,reads,later};
}
const groups={};
for(const [i,c] of data.cases.entries()){
  const r=scores.series[i];
  assert.equal(c.key,r.key);
  const key=r.source+'-'+r.repeat;
  (groups[key]??=[]).push(c);
  for(const mode of compare)replay(c,mode,c.swaps,c.draws.map(t=>t[1]),c.flips,c.coins,r.scores[mode]);
}
const rows=Array.from({length:trials},(_,rep)=>{
  const result=Object.fromEntries(compare.map(k=>[k,{hits:0,reads:0,later:0}]));
  for(const [key,cases] of Object.entries(groups)){
    assert.equal(cases.length,2);
    const tape=createHash('shake256',{outputLength:800}).update(JSON.stringify([seed,key,rep])).digest();
    const order=Array.from({length:32},(_,i)=>tape[i]%2);
    const flips=Array.from({length:96},(_,i)=>tape[32+i]%2);
    const actions=Array.from({length:96},(_,i)=>tape.readUIntBE(128+i*6,6));
    const coins=Array.from({length:16},(_,i)=>tape.readUIntBE(704+i*6,6));
    for(const c of cases)for(const k of compare){
      const x=replay(c,k,order,actions,flips,coins);
      result[k].hits+=x.hits;
      result[k].reads+=x.reads;
      result[k].later+=x.later;
    }
  }
  for(const item of Object.values(result)){
    item.net=(105*item.hits-4*item.reads-22*64*data.cases.length)/10;
  }
  return result;
});
const deltas=Object.fromEntries(compare.slice(1).map(k=>{
  return [k,Object.fromEntries(['hits','net','later'].map(m=>{
    const v=rows.map(r=>Math.round(10*(r.active[m]-r[k][m]))/10);
    return [m,{mean:v.reduce((s,x)=>s+x,0)/trials,wins:v.filter(x=>x>0).length,losses:v.filter(x=>x<0).length}];
  }))];
}));
const result={seed,trials,deltas,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('sensitivity'));
console.log(deltas);
