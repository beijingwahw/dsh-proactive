// Post hoc. Start a four-window quota at each of four phases. No
// wraparound. All strategies run on the same 60 scored days per offset.
import {read,simulate,cases,paths,drawsFor,seed} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const modes=['tree','fair','one','open','strong','frozen'];
const sourceIds=[...new Set(paths.map(p=>p.source))];
const empty=()=>Object.fromEntries(modes.map(m=>[m,{unpaid:0,hits:0,lags:[0,0,0,0]}]));
function run(offset){
  const sources=Object.fromEntries(sourceIds.map(n=>[n,empty()]));
  const totals=empty();
  for(let rep=0;rep<64;rep++){
    for(let i=0;i<cases.length;i++){
      const {coins,draws}=drawsFor(rep,i);
      for(const m of modes){
        const r=simulate(i,m,coins,draws,false,null,offset);
        assert.equal(r.trace.length,60+offset);
        assert.equal(r.trace.reduce((s,x)=>s+x[1],0),15);
        for(const row of [sources[paths[i].source][m],totals[m]]){
          for(let t=0;t<60;t++){
            const hit=r.trace[t+offset][3]/64;
            row.lags[t%4]+=hit;
            row.hits+=hit;
            if(t%4)row.unpaid+=hit;
          }
        }
      }
    }
  }
  return {offset,totals,sources};
}
const rows=[0,1,2,3].map(run);
const result={postHoc:true,seed,scored:cases.length*60,blocks:cases.length*15,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('./offsets.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./offsets.json')));
for(const row of rows)console.log(row.offset,modes.map(m=>row.totals[m].unpaid));
