// Post hoc attribution only. No policy selection or additional labels
// are exposed to the actor. Compare the same original draw on each window.
import {seed,simulate,cases,paths,read,drawsFor} from './replay.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const sensitivity=JSON.parse(read('./sensitivity.json'));
const H=Math.floor(2**48*.95)/2**48;
assert.equal(sensitivity.seed,seed);
const groups={};
function add(key,row){
  const x=groups[key]??={};
  for(const [name,v] of Object.entries(row))x[name]=(x[name]??0)+v;
}
for(let rep=0;rep<64;rep++){
  const count={tree:0,fair:0,frozen:0};
  for(const [i,c] of cases.entries()){
    const {source}=paths[i];
    const {coins,draws}=drawsFor(rep,i);
    const frozen=simulate(i,'frozen',coins,draws);
    count.frozen+=frozen.unpaid;
    for(const mode of ['tree','fair']){
      const gaps=[];
      const run=simulate(i,mode,coins,draws,false,(t,delta)=>gaps.push(delta));
      count[mode]+=run.unpaid;
      let streak=0;
      for(let t=0;t<64;t++){
        if(t%4===0)continue;
        const [k,,,hit]=run.trace[t], [ref,,,base]=frozen.trace[t];
        const change=k!==ref;
        const d=hit-base;
        streak=change?streak+1:0;
        const y=c.values[t+32].map(v=>Number(v>=0&&v<=1000));
        const mean=(2*H-1)*(y[k]-y[ref]);
        const loss=Number(d<0),win=Number(d>0);
        const prediction=(2*H-1)*Math.abs(gaps[t])*Number(change);
        assert.ok(change||(d===0&&mean===0));
        const row={tasks:1,changed:Number(change),win,loss,net:d,expected:mean,prediction};
        for(const group of ['all','source'+source,'lag'+t%4,'half'+Number(t>=32)])add(mode+'/'+group,row);
        if(change){
          add(mode+'/'+(streak===1?'first':'continued'),row);
          const bucket=Math.abs(gaps[t])<.1?'small':Math.abs(gaps[t])<.2?'middle':'large';
          add(mode+'/'+bucket,row);
        }
      }
    }
  }
  for(const k of Object.keys(count))assert.equal(count[k],sensitivity.trials[rep][k].unpaid);
}
for(const [k,row] of Object.entries(groups)){
  assert.equal(row.win-row.loss,row.net);
  for(const f of Object.keys(row))row[f]/=64;
}
assert.equal(groups['tree/all'].net,sensitivity.tree.frozen.mean);
assert.equal(groups['tree/all'].net-groups['fair/all'].net,sensitivity.tree.fair.mean);
const result={seed,postHoc:true,groups,scope:'mean per paired replay of 960 unpaid tasks, tree or fair minus frozen'};
if(process.argv[2]==='--record')writeFileSync(new URL('./diagnose.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,JSON.parse(read('./diagnose.json')));
console.log(groups['tree/all'],groups['fair/all']);
