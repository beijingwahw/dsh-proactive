// Same tapes, 32 training and 60 evaluation tasks. Keep draws attached to
// their original dates. The fourth offset ends at index 94, no wraparound.
import {ScheduleMemory} from '../../../../src/runtime/file-paired-schedule.ts';
import {withConsensusRegimes} from '../../../../src/runtime/file-paired-schedule-prior.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const prior=read('prior'),extra=withConsensusRegimes(prior);
const hi=Math.floor(2**48*19/20),lo=Math.floor(2**48/20);
const modes=['adaptive','early','late','independent','actual','free','frozen','expanded'];
function run(c,offset,mode){
  const m=mode==='expanded'?new ScheduleMemory(extra,'adaptive'):new ScheduleMemory(prior,mode);
  let hits=0,later=0,reads=0;
  for(let i=0;i<92;i++){
    const j=i+offset;
    const a=m.plan(i<32?c.swaps[j]:0);
    const d=c.draws[j][1],x=a.choice?c.values[j][a.first]:null;
    const k=a.first^Number(d>=(x!==null&&x>1000?lo:hi));
    const y=c.values[j][k];
    m.settle(k,y,x,d);
    if(i<32)continue;
    hits+=Number(y<=1000);
    later+=Number(y<=1000&&i%4>=2);
    reads+=Number(x!==null);
  }
  return {hits,later,reads};
}
const out={postHoc:true,groups:[]};
const archive=read('archive');
for(const sample of ['previous','current']){
  const cases=sample==='current'?read('inputs').cases:
    Array.from({length:7},(_,i)=>read('../phase3-batch'+(145+i)+'/inputs').cases).flat();
  assert.equal(cases.length,sample==='current'?32:archive.series.length);
  for(let offset=0;offset<4;offset++){
    const scores=cases.map(c=>({key:c.key,rows:Object.fromEntries(modes.map(m=>[m,run(c,offset,m)]))}));
    const pooled={};
    for(const m of modes){
      const sum=k=>scores.reduce((n,x)=>n+x.rows[m][k],0);
      const hits=sum('hits'),reads=sum('reads');
      pooled[m]={hits,later:sum('later'),reads,logical:(105*hits-4*reads-22*60*scores.length)/10};
    }
    out.groups.push({sample,offset,pooled,scores});
    console.log(sample,offset,...modes.map(m=>m+'='+[pooled[m].hits,pooled[m].later,pooled[m].reads].join('/')));
  }
}
if(process.argv[2]==='--record')writeFileSync(new URL('offsets.json',import.meta.url),JSON.stringify(out),{flag:'wx'});
else assert.deepEqual(read('offsets'),out);
