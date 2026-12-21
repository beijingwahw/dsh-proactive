// Pure synthetic stress. No real-source estimates, forecasts or promotion.
import {RecoveryMemory} from '../../../../src/runtime/file-paired-recovery.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const prior=read('prior'),Q=2**48,hi=Math.floor(Q*19/20),lo=Math.floor(Q/20);
const bins=[[0,lo],[lo,hi],[hi,Q]];
const modes=['full','rotate','patrol','baseline','original'];
const pass=950,fail=1150;
function run(m,i,target,d){
  const a=m.plan(i<32?i%2:0),x=a.choice?(a.first===target?pass:fail):null;
  const k=a.first^Number(d>=(x===fail?lo:hi)),hit=k===target;
  const s=m.settle(k,hit?pass:fail,x,d);
  assert.equal(s.last,k);
  assert.equal(s.misses===0,hit||x===pass);
  return {hit,visible:hit||x===pass,paid:x!==null,spent:s.spent};
}
function probability(mode,onset,target,duration){
  const neverSeen=[0,0,0,0],noHit=[0,0,0,0];
  let seenWithoutHit=0;
  // Stop a path after its first actual hit. Replay from the admission
  // stream rather than assigning private state or redrawing dispatch.
  function branch(prefix,weight,seen){
    const m=new RecoveryMemory(prior,mode);
    for(let i=0;i<onset;i++)run(m,i,-1,Q/2);
    let event;
    for(const [j,d] of prefix.entries())event=run(m,onset+j,j<duration?target:-1,d);
    if(event?.hit)return;
    const j=prefix.length-1;
    if(event){
      seen||=event.visible;
      if(!seen)neverSeen[j]+=weight;
      else if(!j)seenWithoutHit+=weight;
      noHit[j]+=weight;
    }
    if(j<3)for(const [d,u] of bins)branch([...prefix,d],weight*(u-d)/Q,seen);
  }
  branch([],1,false);
  if(duration>=4&&['full','rotate'].includes(mode)){
    for(let j=0;j<4;j++){
      assert.ok(neverSeen[j]<=(hi/Q)*(1-hi/Q)**j+1e-14);
      assert.ok(noHit[j]+1e-14>=neverSeen[j]);
    }
  }
  return {neverSeen,noHit,seenWithoutHit};
}
const results={synthetic:true,assumption:'32+ consecutive both-fail windows, alternating orders in training and middle dispatch until onset',arms:{}};
for(const mode of modes){
  const m=new RecoveryMemory(prior,mode);
  let reads;
  for(let i=0;i<96;i++)reads=run(m,i,-1,Q/2).spent;
  const arm=results.arms[mode]={readsWithoutRecovery:reads};
  for(const duration of [1,4]){
    const rows=[];
    for(let onset=32;onset<=92;onset++)for(let target=0;target<2;target++){
      rows.push(probability(mode,onset,target,duration));
    }
    const mean=f=>rows.reduce((s,r)=>s+f(r),0)/rows.length;
    const max=f=>Math.max(...rows.map(f));
    arm[duration===1?'oneWindow':'persistent']={cases:rows.length,
      immediate:1-mean(x=>x.noHit[0]),seenButMissed:mean(x=>x.seenWithoutHit),
      delay:mean(x=>x.noHit.reduce((a,b)=>a+b,0)),
      maxUnservedAfterSeeing:[0,1,2,3].map(j=>max(x=>x.noHit[j]-x.neverSeen[j])),
      worstNoHit:[0,1,2,3].map(j=>max(x=>x.noHit[j])),
      worstUnseen:[0,1,2,3].map(j=>max(x=>x.neverSeen[j]))};
  }
  console.log(mode,reads,arm.oneWindow.immediate,arm.persistent.delay,arm.persistent.worstUnseen.at(-1));
}
assert.ok(results.arms.full.persistent.seenButMissed>0);
// Compare on the same input. Maxima over different inputs may coincide.
assert.ok(results.arms.full.persistent.maxUnservedAfterSeeing[3]>0);
assert.equal(results.arms.full.readsWithoutRecovery,8);
assert.equal(results.arms.baseline.readsWithoutRecovery,0);
if(process.argv[2]==='--record')writeFileSync(new URL('stress.json',import.meta.url),JSON.stringify(results,null,2),{flag:'wx'});
else assert.deepEqual(read('stress'),results);
