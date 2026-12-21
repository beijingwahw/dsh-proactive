// Replay the entire series including training. No native CPU or latency claim.
import {DriftLearner} from '../../../../src/runtime/file-paired-drift.ts';
import {fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),scores=read('scores'),prior=read('prior');
const hi=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
const seed='paired-drift.v1/all-draws',trials=64;
const compare=['full','free','frozen','stationary','fixed','binary','static','shuffle','reset'];
function replay(c,mode,orders,actions,flips,expected) {
  const filter=new DriftLearner(prior,mode);
  let hits=0,reads=0,idx=0;
  for(let i=0;i<96;i++){
    const p=filter.plan(i<32?orders[i]:0);
    const role=actions[i]<hi?p.rank:1-p.rank;
    const v=c.values[i][role],hit=Number(v>=0&&v<=1000);
    if(i>=32)hits+=hit;
    if(expected)assert.deepEqual(expected.path[i],[p.rank,role,hit]);
    const q=filter.condition(role,v,flips[i]);
    if(q){
      if(q.read)reads++;
      if(expected){
        const saved=expected.offers[idx++];
        assert.equal(saved.index,i);
        assert.equal(saved.read,q.read);
        assert.ok(Math.abs(saved.net-q.net)<1e-9);
      }
    }
    filter.advance(q?.read?c.values[i][q.other]:null);
  }
  if(expected){
    assert.equal(idx,expected.offers.length);
    assert.equal(hits,expected.hits);
    assert.equal(reads,expected.reads);
  }
  return {hits,reads};
}
const groups={};
for(const [i,c] of data.cases.entries()){
  const r=scores.series[i];
  assert.equal(c.key,r.key);
  const key=r.source+'-'+r.repeat;
  (groups[key]??=[]).push(c);
  for(const mode of compare)replay(c,mode,c.swaps,c.draws.map(t=>t[1]),c.flips,r.scores[mode]);
}
const rows=Array.from({length:trials},(_,rep)=>{
  const result=Object.fromEntries(compare.map(k=>[k,{hits:0,reads:0}]));
  for(const [key,cases] of Object.entries(groups)){
    assert.equal(cases.length,2);
    const tape=createHash('shake256',{outputLength:704}).update(JSON.stringify([seed,key,rep])).digest();
    const order=Array.from({length:32},(_,i)=>tape[i]%2);
    const flips=Array.from({length:96},(_,i)=>tape[32+i]%2);
    const actions=Array.from({length:96},(_,i)=>tape.readUIntBE(128+i*6,6));
    for(const c of cases)for(const k of compare){
      const x=replay(c,k,order,actions,flips);
      result[k].hits+=x.hits;
      result[k].reads+=x.reads;
    }
  }
  for(const item of Object.values(result)){
    item.net=(105*item.hits-4*item.reads-22*64*data.cases.length)/10;
  }
  return result;
});
const deltas=Object.fromEntries(compare.slice(1).map(k=>{
  const v=rows.map(r=>Math.round(10*(r.full.net-r[k].net))/10);
  return [k,{mean:v.reduce((s,x)=>s+x,0)/trials,wins:v.filter(x=>x>0).length,losses:v.filter(x=>x<0).length}];
}));
const result={seed,trials,deltas,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('sensitivity'));
console.log(deltas);
