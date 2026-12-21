import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {horizonChoice} from '../../../../src/runtime/file-paired-horizon.ts';
import {sampleChoice} from '../../../../src/runtime/file-paired-acquisition.ts';

const archive=(name)=>JSON.parse(gunzipSync(readFileSync(new URL('../phase3-batch142/'+name,import.meta.url))));
const old=archive('traces/1d69a5514ad0a5fa-horizon.json.gz');
for (const [i,w] of old.windows.entries()){
  if(i<32||i%4)continue;
  const {acquisition:a}=JSON.parse(w.receipt);
  const {version,horizon,draw,grid,forecast,choice,preferred,first,read,...recorded}=a;
  assert.deepEqual(horizonChoice('horizon',i-32,forecast),recorded);
}
const w=archive('traces-calibrated/1d69a5514ad0a5fa-calibrated-risk.json.gz').windows[76];
const row=w.saved.records[0], action=JSON.parse(w.artifacts[row.operationId+'.json']);
assert.equal(action.scope,'s1');
assert.equal(row.verdict.accepted[action.scope],true);
assert.equal(row.verdict.accepted[JSON.parse(w.artifacts[row.information.operationId+'.json']).scope],false);

const {robustChoice}=await import('../../../../src/runtime/file-paired-robust.ts');
const grid=2**48;
const decide=(scores)=>robustChoice(scores);
assert.deepEqual(decide([[1, -1],[-.01,2]]).parts,[16,0,0]);
assert.deepEqual(decide([[1,0],[0,2]]).parts,[16,0,0]);
assert.deepEqual(decide([[1,.2],[.1,.2]]).parts,[0,0,16]);
assert.deepEqual(decide([[.2,1],[.2,.1]]).parts,[0,16,0]);
const tie=decide([[1,.5],[.5,2]]);
assert.deepEqual(tie.parts,[0,8,8]);
assert.equal(sampleChoice(tie.parts,grid/2-1),1);
assert.equal(sampleChoice(tie.parts,grid/2),2);
for (const v of [[],[[1]],[[1,NaN]],[[1,Infinity]],[[1,2,3]]])assert.throws(()=>decide(v));
console.log('Archived admission, actual action and robust purchase counterexamples passed.');
