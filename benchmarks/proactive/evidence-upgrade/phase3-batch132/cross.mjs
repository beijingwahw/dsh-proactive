// Post-hoc replay, no training, no new calls to any tool. Fix the dates,
// native draws, labels and training at the start of each evaluation.
// Offset affects paid dates only. No data-driven choice of the best one.
import {gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {simulate,drawsFor} from './replay.mjs';

const modes=['frozen','guard','open','adapt','fresh'];
const reps=64;
const load=(batch,name)=>{
  const bytes=readFileSync(new URL('../phase3-batch'+batch+'/'+name,import.meta.url));
  return JSON.parse(name.endsWith('.gz')?gunzipSync(bytes):bytes);
};
const empty=()=>Object.fromEntries(modes.map(k=>[k,0]));

function experiment(batch,trainingArm){
  const {cases}=load(batch,'inputs.json');
  const {paths}=load(batch,'scores.json');
  const world=cases.map((c,i)=>{
    const trace=load(batch,'traces/'+c.key+'-'+trainingArm+'.json.gz');
    assert.equal(trace.key,paths[i].key);
    assert.equal(trace.checkpoints[0].cursor,32);
    assert.equal(trace.cfg.mode,trainingArm);
    // All three batches share B125 training, B130 world, and the same
    // actual action on eval slot zero with the original recorded draws.
    const start=trace.checkpoints[0];
    const env={start,c,expected:paths[i].scores[trainingArm]};
    const mode=batch===132?'guard':'adapt';
    const result=simulate(i,mode,c.coins,c.draws.slice(32).map(x=>x[1]),true,0,env);
    const actual=paths[i].scores[trainingArm].path.slice(32);
    assert.equal(result.hits,actual.reduce((s,x)=>s+x[3],0));
    assert.equal(result.unpaid,actual.reduce((s,x)=>s+(1-x[1])*x[3],0));
    return env;
  });
  const rows=[];
  for(let slot=0;slot<4;slot++){
    const totals=empty(),sources={};
    for(let i=0;i<cases.length;i++){
      const {source,repeat}=paths[i];
      const by=sources[source]??=empty();
      for(let rep=0;rep<reps;rep++){
        // Use the B132 registered sensitivity seed and draw map throughout.
        const {coins,draws}=drawsFor(rep,i,{source,repeat});
        for(const k of modes){
          const {unpaid}=simulate(i,k,coins,draws,false,slot,world[i]);
          totals[k]+=unpaid/reps;
          by[k]+=unpaid/reps;
        }
      }
    }
    if(batch===132)for(const k of modes){
      if(k==='open')continue;
      const row=load(batch,'sensitivity.json').offsets[slot];
      assert.equal(totals[k],row.trials.reduce((s,r)=>s+r[k].unpaid,0)/reps);
    }
    rows.push({slot,totals,sources});
  }
  return {batch,cases:cases.length,windows:cases.length*48,rows};
}
const summary=[experiment(130,'adapt'),experiment(131,'early'),experiment(132,'guard')];
const result={postHoc:true,reps,summary,scope:'mean uninspected hits, paired dates and frozen training, no promotion'};
const file=new URL('./cross.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(file,JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(readFileSync(file)));
for(const x of summary)console.log(x.batch,modes.map(m=>x.rows.reduce((s,r)=>s+r.totals[m],0)/4));
