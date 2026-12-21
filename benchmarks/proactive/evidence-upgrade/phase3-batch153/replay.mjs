// Recreate fixed outcomes first, then redraw order, swap control and native action
// across the full training and evaluation series. No native timing extrapolation.
import {RecoveryMemory} from '../../../../src/runtime/file-paired-recovery.ts';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url)));
const spec=read('protocol'),data=read('inputs'),prior=read('prior');
const hi=Math.floor(2**48*19/20),lo=Math.floor(2**48/20);
function replay(c,t,mode,keep){
  const memory=new RecoveryMemory(prior,mode);
  let hits=0,later=0,reads=0;
  const path=[];
  for(let i=0;i<96;i++){
    const a=memory.plan(i<32?t.order[i]:0);
    const x=a.choice?c.values[i][a.first]:null;
    const k=a.first^Number(t.draw[i]>=(x!==null&&x>1000?lo:hi));
    const value=c.values[i][k],hit=Number(value<=1000);
    memory.settle(k,value,x,t.draw[i],mode==='shuffle'?t.swap[i]:0);
    if(keep)path.push([a.choice,a.first,k,hit]);
    if(a.choice)reads++;
    if(i>=32){hits+=hit;if(i%4>=2)later+=hit;}
  }
  assert.ok(reads<=16);
  return {hits,later,reads,logical:(105*hits-4*reads-64*22)/10,...(keep?{path}:{})};
}
const cases=data.cases.map(c=>({...c,...spec.cases.find(x=>x.key===c.key)}));
function trial(rep){
  const out={};
  for(const c of cases){
    const tape=createHash('shake256',{outputLength:704}).update(JSON.stringify([spec.version,c.source,c.repeat,rep])).digest();
    const t=rep<0?{order:c.swaps,draw:c.draws.map(x=>x[1]),swap:c.flips}:{
      order:Array.from(tape.subarray(0,32),n=>n%2),
      swap:Array.from(tape.subarray(32,128),n=>n%2),
      draw:Array.from({length:96},(_,i)=>tape.readUIntBE(128+6*i,6))};
    const scores=Object.fromEntries(data.arms.map(m=>[m,replay(c,t,m,rep<0)]));
    assert.deepEqual(scores.static,scores.reset);
    out[c.key]=scores;
  }
  return out;
}
const result={fixed:trial(-1),rows:Array.from({length:16},(_,i)=>trial(i))};
if(process.argv[2]==='--record')writeFileSync(new URL('redraw.json',import.meta.url),JSON.stringify(result),{flag:'wx'});
else assert.deepEqual(read('redraw'),result);
console.log('Reproduced full training and evaluation with 16 paired redraws.');
