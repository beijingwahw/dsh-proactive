import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {scoreNatural} from './score-native-file-history.mjs';

const [evidence,repeat,inputs,output]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f));
const audit=[];
for(const [panel,model] of [['local'],['npm'],['npm-next'],['npm-next','joint-pair.v1']]){
  const protocol=read(path.join(evidence,panel==='npm-next'?'joint-protocol.json':'protocol.json'));
  const data=read(path.join(inputs,'dsh69-'+panel+'-input.json'));
  const tape=read(path.join(evidence,panel+'-tape.json'));
  assert.deepEqual(read(path.join(repeat,panel+'-tape.json')),tape);
  const runs=dir=>protocol.arms.map(([m,i])=>JSON.parse(gunzipSync(fs.readFileSync(
    path.join(dir,[panel,m,i,...(model?[model]:[])].join('-')+'.json.gz')))));
  const originals=runs(evidence),copies=runs(repeat);
  const first=scoreNatural(protocol,data,tape,originals,model),second=scoreNatural(protocol,data,tape,copies,model);
  const registered=panel==='npm-next'?panel+'-'+(model?'joint':'independent'):panel;
  assert.deepEqual(first,read(path.join(evidence,registered+'-score.json')));
  for(const result of [first,second])for(const entry of Object.values(result.summaries)){
    delete entry.fullRunCpuMs;delete entry.fullRunWallMs;
  }
  assert.deepEqual(first,second);
  // Change one input at a time. Every rejection uses the independent scorer itself.
  const r=originals[0].records.at(-1);
  function reject(target,key,value){
    const original=target[key];target[key]=value;
    try{assert.throws(()=>scoreNatural(protocol,data,tape,originals,model));}finally{target[key]=original;}
  }
  reject(r,'reportedNet',r.reportedNet+1);
  reject(r.artifact,'digest','0'.repeat(64));
  reject(r.action.behaviorProbabilities,r.action.chosenModel,.5);
  reject(r.action.predictions,r.action.chosenModel,.234567);
  reject(r.query.context,'parentDecisionId',r.action.id);
  if(model)reject(r.prior.context.windowForecast.joint,'windowIds',[]);
  audit.push({panel,model:model??'independent',node:[originals[0].resources.node,copies[0].resources.node],
    trajectories:originals.length,tasksPerTrajectory:originals[0].records.length,
    fixedInputScoresMatch:true,rejectedForgeries:model?6:5});
}
const oldPanel=read(path.join(inputs,'dsh69-npm-input.json')),newPanel=read(path.join(inputs,'dsh69-npm-next-input.json'));
const oldCommits=new Set(oldPanel.rows.map(r=>r.commit));
assert.ok(newPanel.rows.every(r=>!oldCommits.has(r.commit)));
fs.writeFileSync(output,JSON.stringify({panelsDisjoint:true,audit},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(audit));
