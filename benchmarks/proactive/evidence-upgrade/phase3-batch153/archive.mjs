// Post-registration replication only. No scores from this script enter the gate.
import {RecoveryMemory} from '../../../../src/runtime/file-paired-recovery.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const prior=read('prior');
const hi=Math.floor(2**48*19/20),lo=Math.floor(2**48/20);
const modes=read('protocol').arms.filter(x=>x!=='shuffle');
function run(c,mode){
  const m=new RecoveryMemory(prior,mode);
  let hits=0,later=0,reads=0,delayed=0;
  for(let i=0;i<96;i++){
    const a=m.plan(i<32?c.swaps[i]:0);
    const d=c.draws[i][1],x=a.choice?c.values[i][a.first]:null;
    const k=a.first^Number(d>=(x!==null&&x>1000?lo:hi));
    const y=c.values[i][k];
    m.settle(k,y,x,d,0);
    if(i<32)continue;
    hits+=Number(y<=1000);
    later+=Number(y<=1000&&i%4>=2);
    reads+=Number(x!==null);
    delayed+=Number(x!==null&&i%4===1);
  }
  return {hits,later,reads,delayed};
}
const series=[];
for(let batch=145;batch<=152;batch++){
  const base='../phase3-batch'+batch+'/';
  const data=read(base+'inputs'),spec=read(base+'protocol');
  for(const c of data.cases){
    const meta=spec.cases.find(x=>x.key===c.key);
    const scores=Object.fromEntries(modes.map(m=>[m,run(c,m)]));
    series.push({key:c.key,batch,repo:spec.sources[meta.source].repo,scores});
  }
}
const pooled={};
for(const mode of modes){
  const sum=k=>series.reduce((n,x)=>n+x.scores[mode][k],0);
  const hits=sum('hits'),reads=sum('reads');
  pooled[mode]={hits,later:sum('later'),reads,delayed:sum('delayed'),logical:(105*hits-4*reads-22*64*series.length)/10};
}
const out={postHoc:true,pooled,series};
if(process.argv[2]==='--record')writeFileSync(new URL('archive.json',import.meta.url),JSON.stringify(out),{flag:'wx'});
else assert.deepEqual(read('archive'),out);
console.table(pooled);
