import assert from 'node:assert/strict';
import {probeEstimate,planProbe} from '../../../../src/runtime/file-paired-probe.ts';
import {FILE_ACTION_GRID as G} from '../../../../src/runtime/file-action-sampling.ts';
const H=Math.floor(19*G/20)/G,L=Math.floor(G/20)/G;
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-13,[x,y].join(' '));
let worst=0,naive=0,bias=0;
for(const s of [0,1])for(const y of [[0,0],[0,1],[1,0],[1,1]]){
  const truth=y[s]-y[s^1];
  let mean=0,v=0,w=0,incorrect=0;
  for(const inspect of [0,1])for(const pair of [true,false]){
    const p=y[inspect]?H:L;
    const chance=.5*(pair?1-p:p);
    const labels=y.map((v,k)=>pair||k===inspect?Boolean(v):null);
    const a=probeEstimate(s,inspect,labels);
    close(a.expectedHits,a.contrast*(2*H-1));
    mean+=chance*a.contrast;
    incorrect+=chance*truth*Number(pair);
    v+=chance*(a.contrast-truth)**2;
    w+=chance*(a.centered-truth)**2;
  }
  close(mean,truth);
  worst=Math.max(worst,v);
  naive=Math.max(naive,w);
  bias=Math.max(bias,Math.abs(truth-incorrect));
}
assert.ok(worst<.251&&naive===1&&bias>.49);
assert.throws(()=>probeEstimate(0,0,[null,true]));
const tape=Array.from({length:64},()=>[0,G/2]);
for(const [mode,index,spent,ref,expected] of [['target',32,0,1,.75],['target',33,0,0,.125],
  ['uniform',33,0,0,Math.floor(G/3)/G],['masked',35,0,0,1],['target',35,1,1,0]]){
  const a=planProbe(mode,tape[index-32],index,spent,0,ref);
  assert.equal(a.probability,expected);
  assert.equal(a.read,expected>0);
  assert.equal(a.first,ref===1&&a.read?1:0);
  if(expected&&expected<1)assert.equal(planProbe(mode,[expected*G,0],index,spent,0,ref).read,false);
}
console.log({worst,naive,bias});
