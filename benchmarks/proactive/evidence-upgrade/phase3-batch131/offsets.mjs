// Post hoc: start a four-task quota at each of four phases. No circular
// replay. Warm up skipped dates on free decisions, then score 15 full
// blocks at all offsets with the same action tapes indexed by date.
import {read,simulate,cases,paths,drawsFor,seed} from './replay.mjs';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const modes=['timed','raw','early','late','uniform','frozen','noRead'];
const sources=[...new Set(paths.map(p=>p.source))];
const empty=()=>Object.fromEntries(modes.map(m=>[m,{hits:0,unpaid:0}]));
function run(offset){
  const sums=Object.fromEntries(sources.map(n=>[n,empty()]));
  const totals=empty();
  for(let rep=0;rep<64;rep++){
    for(let i=0;i<cases.length;i++){
      const {coins,draws,when}=drawsFor(rep,i);
      for(const m of modes){
        const r=simulate(i,m,coins,draws,when,false,offset);
        for(const f of ['hits','unpaid']){
          sums[paths[i].source][m][f]+=r[f]/64;
          totals[m][f]+=r[f]/64;
        }
      }
    }
  }
  return {offset,totals,sums};
}
const rows=[0,1,2,3].map(run);
const result={postHoc:true,seed,scored:cases.length*60,blocks:cases.length*15,rows};
if(process.argv[2]==='--record')writeFileSync(new URL('./offsets.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./offsets.json')));
console.log(modes);
for(const row of rows)console.log(row.offset,modes.map(m=>row.totals[m].hits));
