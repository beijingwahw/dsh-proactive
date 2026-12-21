import {Starts} from './starts.mjs';
// Power and false switches under an explicit generative mechanism.
// Use the production test, update a separate shadow from observable labels.
import {planChallenge,resolveChallenge} from '../../../../src/runtime/file-paired-evidence.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';

const runs=2000,grid=2**48;
const alt=(x,y)=>[(1-x)*(1-y),(1-x)*y,x*(1-y),x*y];
const scenarios={
  tie:()=>[.5,.5],
  sharedDrift:t=>t%16<8?[.9,.9]:[.1,.1],
  stationary:()=>[.7,.3],
  weak:()=>[.4,.6],
  strong:()=>[.1,.9],
  late:t=>t<40?[.9,.1]:[.1,.9],
  transient:t=>t<24?[.1,.9]:[.9,.1],
};
const delayed=process.argv.includes('--delayed');
const results={};
for(const [name,truth] of Object.entries(scenarios)){
  const r={ever:0,switches:0,gain:0,switchTime:0,falseAfterReturn:0};
  for(let i=0;i<runs;i++){
    const tape=createHash('shake256',{outputLength:6*4*64}).update('b129-mechanism-'+i).digest();
    const mix=delayed?new Starts():null;
    let logs=[0,0,0],seen=false;
    const means=[.7,.3];
    for(let t=0;t<64;t++){
      const u=j=>tape.readUIntBE(6*(4*t+j),6);
      const read=t%4===0,probs=truth(t);
      const c=planChallenge('gate',{shadow:alt(...means),reference:0},logs,read?u(0):null);
      const k=c.first;
      const y=probs.map((x,j)=>u(j+2)<Math.floor(x*grid));
      const chosen=u(1)<Math.floor((!read||y[k]?19:1)*grid/20)?k:1-k;
      if(!read&&k){
        r.switches++;
        if(!seen){r.ever++;r.switchTime+=t;seen=true;}
        r.gain+=Number(y[chosen])-Number(y[1-chosen]);
        if(probs[0]>probs[1])r.falseAfterReturn++;
      }
      const labels=[null,null];
      if(read)labels[k]=y[k];
      labels[chosen]=y[chosen];
      const observed=resolveChallenge(c,labels,true);
      if(mix){
        mix.take(observed.factors);
        logs=Array(3).fill(Math.log(mix.capital()));
      }else logs=observed.logs;
      for(let j=0;j<2;j++)if(labels[j]!==null)means[j]=.8*means[j]+.2*(.01+.98*Number(labels[j]));
    }
  }
  results[name]=r;
}
for(const k of ['tie','sharedDrift','stationary'])assert.ok(results[k].ever<runs/10);
assert.ok(results.strong.ever>results.weak.ever);
const snapshot={...(delayed?{postHoc:true}:{}),synthetic:true,runs,results};
const file=new URL(delayed?'./late-mechanism.json':'./mechanism.json',import.meta.url);
if(process.argv.includes('--record'))writeFileSync(file,JSON.stringify(snapshot,null,2),{flag:'wx'});
else assert.deepEqual(snapshot,JSON.parse(readFileSync(file)));
console.log(snapshot);
