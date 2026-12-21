// Replay the entire series including training. No native CPU or latency claim.
import {TrialMemory} from '../../../../src/runtime/file-paired-trial.ts';
import {fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),scores=read('scores'),prior=read('../phase3-batch147/prior');
const hi=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
const seed='paired-trial.v1/all-draws',trials=64;
const compare=data.arms;
function replay(c,mode,orders,actions,flips,coins,expected) {
  const filter=new TrialMemory(prior,mode);
  let hits=0,reads=0,idx=0;
  for(let i=0;i<96;i++){
    const p=filter.plan(i<32?orders[i]:0);
    const role=actions[i]<hi?p.rank:1-p.rank;
    const v=c.values[i][role],hit=Number(v>=0&&v<=1000);
    if(i>=32)hits+=hit;
    if(expected)assert.deepEqual(expected.path[i],[p.rank,role,hit]);
    const coin=i>=31&&i<=91&&i%4===3?coins[(i-31)/4]:0;
    const {quote:q,verdict}=filter.condition(role,v,coin,mode==='shuffle'?flips[i]:0);
    if(verdict&&expected){
      const x=expected.verdicts[reads-1];
      for(const key of ['support','origin','role','accept','reason'])assert.equal(verdict[key],x[key]);
      for(const key of ['logGain','brierGain'])assert.ok(Math.abs(verdict[key]-x[key])<1e-9);
    }
    if(q){
      if(q.read)reads++;
      if(expected){
        const saved=expected.offers[idx++];
        assert.equal(saved.i,i);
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
  for(const mode of compare)replay(c,mode,c.swaps,c.draws.map(t=>t[1]),c.flips,c.coins,r.scores[mode]);
}
const rows=Array.from({length:trials},(_,rep)=>{
  const result=Object.fromEntries(compare.map(k=>[k,{hits:0,reads:0}]));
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
    }
  }
  for(const item of Object.values(result)){
    item.net=(105*item.hits-4*item.reads-22*64*data.cases.length)/10;
  }
  return result;
});
const deltas=Object.fromEntries(compare.slice(1).map(k=>{
  const v=rows.map(r=>Math.round(10*(r.trial.net-r[k].net))/10);
  return [k,{mean:v.reduce((s,x)=>s+x,0)/trials,wins:v.filter(x=>x>0).length,losses:v.filter(x=>x<0).length}];
}));
const result={seed,trials,deltas,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('sensitivity.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('sensitivity'));
console.log(deltas);
