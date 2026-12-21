// Post-hoc policy replay with the same 64 random tapes.
import {TransientFilePolicy} from '../../../../src/runtime/file-paired-transient.ts';
import {DriftLearner} from '../../../../src/runtime/file-paired-drift.ts';
import {fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),scores=read('scores'),prior=read('prior'),tapes=read('sensitivity');
const independent=read('transient');
const hi=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
function replay(c,orders,draws,expected){
  const f=new TransientFilePolicy(prior);
  const reference=expected?new DriftLearner(prior,'free'):null;
  let hits=0,reads=0,expiry=-1;
  for(let i=0;i<96;i++){
    const order=i<32?orders[i]:0;
    const p=f.plan(order);
    reference?.plan(order);
    const role=p.rank^Number(draws[i]>=hi);
    const value=c.values[i][role],hit=Number(value<=1000);
    const q=f.condition(role,value);
    reference?.condition(role,value,0);
    if(expected){
      assert.equal(!!p.temporary,i<=expiry);
      if(p.temporary)assert.equal(p.temporary.through,expiry);
      assert.deepEqual({rank:p.rank,role,hit,read:!!q?.read},expected.path[i]);
    }
    if(i>=32)hits+=hit;
    if(q?.read){reads++;expiry=i+4;}
    f.advance(q?.read?c.values[i][q.other]:null);
    if(reference){
      reference.advance(null);
      // Replaying only the actual, selected labels must reproduce ALL
      // posterior weights. A hidden direct write would violate this.
      assert.deepEqual(f.checkpoint().executionModel,reference.checkpoint());
    }
  }
  assert.equal(f.checkpoint().temporary,null);
  return {hits,reads};
}
function total(rep){
  let hits=0,reads=0;
  for(const [i,c] of data.cases.entries()){
    const r=scores.series[i],saved=independent.series[i];
    assert.equal(saved.key,c.key);
    const key=r.source+'-'+r.repeat;
    const tape=createHash('shake256',{outputLength:704}).update(JSON.stringify([tapes.seed,key,rep])).digest();
    const orders=rep===null?c.swaps:Array.from({length:32},(_,j)=>tape[j]%2);
    const actions=rep===null?c.draws.map(v=>v[1]):Array.from({length:96},(_,j)=>tape.readUIntBE(128+j*6,6));
    const out=replay(c,orders,actions,rep===null?saved:null);
    hits+=out.hits;reads+=out.reads;
  }
  return {hits,reads,net:(105*hits-4*reads-22*64*data.cases.length)/10};
}
const original=total(null);
const rows=tapes.rows.map((_,i)=>total(i));
const diffs=Object.fromEntries(['full','free','frozen'].map(k=>{
  const d=rows.map((v,i)=>Math.round(10*(v.net-tapes.rows[i][k].net))/10);
  return [k,{mean:d.reduce((x,y)=>x+y,0)/d.length,wins:d.filter(v=>v>0).length,losses:d.filter(v=>v<0).length}];
}));
const result={promotion:false,original,rows,diffs};
if(process.argv[2]==='--record')writeFileSync(new URL('temporary.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('temporary'));
console.log(original,diffs);
