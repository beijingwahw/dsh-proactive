import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const actor=fileURLToPath(new URL('./branch-actor.mjs',import.meta.url));
const run=messages=>spawnSync(process.execPath,['--import','tsx',actor],{
  encoding:'utf8',input:messages.map(m=>JSON.stringify(m)).join('\n')+'\n'});
const start={type:'start',visible:[]};
const ask={type:'choose',window:{id:'w1',version:'2.0.0',candidates:[{name:'pkg',version:'1.0.0'}]}};
const settle={type:'settle',id:'w1',consumer:'pkg',range:'^1.0.0'};
const next={type:'choose',window:{...ask.window,id:'w2'}};
const good=run([start,ask,settle,next,{...settle,id:'w2'}]);
assert.equal(good.status,0,good.stderr);
const rows=good.stdout.trim().split('\n').map(s=>JSON.parse(s));
assert.equal(rows[1].predictions.pkg,.5);
assert.equal(rows[3].predictions.pkg,2/3);
for(const [label,messages] of [
  ['unmatched receipt',[start,ask,{...settle,id:'w2'}]],
  ['unknown outcome',[start,ask,next]],
  ['hidden verdict',[start,{...ask,window:{...ask.window,validity:'excluded'}},settle]],
  ['semantic candidate alias',[start,{...ask,window:{...ask.window,candidates:[{name:'pkg',version:'1.0.0',wouldAlert:1}]}},settle]],
  ['invented prior label',[{type:'start',visible:[{receipt:'old',consumer:'pkg',upstream:'1.0.0',hit:1}]}]],
  ['duplicate receipt',[start,ask,settle,ask,settle]],
]) assert.notEqual(run(messages).status,0,label);
console.log('passed: original forecasts, receipt order, exact observation fields, no duplicate decisions');
