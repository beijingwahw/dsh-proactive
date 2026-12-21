// Secondary test of the unmodified B148 delayed reader on all new sources.
// Separate information contract and baseline. No native timing claim.
import {TrialMemory} from '../../../../src/runtime/file-paired-trial.ts';
import {DelayedTrial} from '../../../../src/runtime/file-paired-delayed.ts';
import {fileActionDistribution} from '../../../../src/runtime/file-action-sampling.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const data=read('inputs'),scores=read('scores'),prior=read('../phase3-batch147/prior');
const hi=fileActionDistribution(['s0','s1'],'s0').actionDistribution.thresholds.s0;
const request=x=>({index:x.index,decision:x.decision,operation:x.operation,role:1-x.role});

function replay(c,orders,actions,coins){
  const m=new DelayedTrial(prior);
  const eager=new TrialMemory(prior,'trial'),free=new TrialMemory(prior,'free');
  let baseline=0;
  const seen=new Set(),inputs=[],events=[];
  let hits=0,r;
  for(let i=0;i<96;i++){
    const a=m.plan(i<32?orders[i]:0);
    const role=actions[i]<hi?a.rank:1-a.rank;
    const coin=i>=31&&i<=91&&i%4===3?coins[(i-31)/4]:0;
    const f=free.plan(i<32?orders[i]:0);
    const b=actions[i]<hi?f.rank:1-f.rank;
    if(i>=32)baseline+=Number(c.values[i][b]<=1000);
    free.condition(b,c.values[i][b],coin);free.advance(null);
    const comparison=eager?.plan(i<32?orders[i]:0);
    if(comparison)assert.equal(a.rank,comparison.rank);
    const step={index:i,role,value:c.values[i][role],coin,
      decision:'d'+i,operation:'o'+i};
    inputs.push(step);
    if(i>=32)hits+=Number(step.value<=1000);
    let count=0;
    r=m.settle(step,x=>{
      assert.equal(++count,1);
      assert.ok(x.index===i||x.index===i-3);
      assert.deepEqual(x,request(inputs[x.index]));
      assert.ok(!seen.has(x.index));
      seen.add(x.index);
      return {...x,value:c.values[x.index][x.role]};
    });
    assert.ok(17+5*Number(step.value>1000)+4*count<=26);
    if(eager){
      const q=eager.condition(role,step.value,coin).quote;
      assert.deepEqual(r.quote,q);
      eager.advance(q?.read?c.values[i][q.other]:null);
      if(r.state)assert.deepEqual(r.state,eager.checkpoint());
    }
    if(r.deferred||r.resolved||r.skipped)events.push({i,deferred:r.deferred,resolved:r.resolved,skipped:r.skipped});
  }
  assert.ok(r.state);
  assert.equal(r.reads,seen.size);
  return {baseline,hits,reads:r.reads,reservations:r.reservations,released:r.released,events};
}

const groups={},cases=[];
for(const [i,c] of data.cases.entries()){
  const s=scores.series[i];
  assert.equal(s.key,c.key);
  const r=replay(c,c.swaps,c.draws.map(a=>a[1]),c.coins);
  cases.push({key:c.key,...r});
  (groups[s.source+'-'+s.repeat]??=[]).push(c);
}
const sensitivity=read('sensitivity');
const rows=sensitivity.rows.map((base,rep)=>{
  let reads=0,hits=0,reservations=0,baseline=0;
  for(const [group,cs] of Object.entries(groups)){
    const tape=createHash('shake256',{outputLength:800}).update(JSON.stringify([sensitivity.seed,group,rep])).digest();
    const orders=Array.from({length:32},(_,i)=>tape[i]%2);
    const actions=Array.from({length:96},(_,i)=>tape.readUIntBE(128+i*6,6));
    const coins=Array.from({length:16},(_,i)=>tape.readUIntBE(704+i*6,6));
    for(const c of cs){
      const r=replay(c,orders,actions,coins);
      reads+=r.reads;hits+=r.hits;reservations+=r.reservations;baseline+=r.baseline;
    }
  }
  return {hits,baseline,reads,reservations,released:reservations-reads,vsFree:(105*(hits-baseline)-4*reads)/10};
});
const result={postHoc:true,promotion:false,cases,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('transfer.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(result,read('transfer'));
console.log('Archived and redrawn actions replayed. Disclosures released:',cases.reduce((s,x)=>s+x.released,0));
