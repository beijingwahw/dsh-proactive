import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {mean,describe,read,seed,simulate} from './replay.mjs';

const {arms}=read('./protocol.json');
const modes=[...arms,'frozen'],trials=simulate(modes);
const vs=Object.fromEntries(modes.slice(1).map(k=>[k,describe(trials.map(s=>s.target[0]-s[k][0]))]));
const summary=Object.fromEntries(modes.map(k=>[k,['hits','paidDisagreement','rescues'].map((_,i)=>mean(trials.map(s=>s[k][i])))]));
const result={postHoc:true,nonNative:true,seed,metrics:['hits','paidDisagreement','rescues'],vs,summary,trials};
if(process.argv[2]==='--record')writeFileSync(new URL('./sensitivity.json',import.meta.url),JSON.stringify(result,null,2),{flag:'wx'});
else assert.deepEqual(result,read('./sensitivity.json'));
console.log({vs,summary});
