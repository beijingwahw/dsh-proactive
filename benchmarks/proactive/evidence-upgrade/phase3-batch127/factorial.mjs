import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {mean,describe,read,seed,simulate} from './replay.mjs';

const {arms}=read('./protocol.json');
const modes=[...arms,'frozen','targetPreferred','uniformPreferred'],trials=simulate(modes);
const vs=Object.fromEntries(modes.slice(1).map(k=>[k,describe(trials.map(s=>s.target[0]-s[k][0]))]));
const summary=Object.fromEntries(modes.map(k=>[k,['hits','paidDisagreement','rescues'].map((_,i)=>mean(trials.map(s=>s[k][i])))]));
const original=read('./sensitivity.json');
for(const [n,row] of trials.entries())for(const k in [...arms,'frozen']){
  assert.deepEqual(row[k],original.trials[n][k]);
}
const result={postHoc:true,nonNative:true,seed,metrics:['hits','paidDisagreement','rescues'],vs,summary,trials};
if(process.argv[2]==='--record')writeFileSync(new URL('./factorial.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,read('./factorial.json'));
console.log({vs,summary});
