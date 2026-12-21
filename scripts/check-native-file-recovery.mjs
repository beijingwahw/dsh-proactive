import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {FileChangeDomain} from '../dist/index.mjs';

const [directory,out]=process.argv.slice(2);
const files=fs.readdirSync(directory).filter(n=>n.endsWith('.checkpoint.json.gz')).sort();
assert.ok(files.length>0);
const reports=[];
for(const name of files){
  const raw=gunzipSync(fs.readFileSync(path.join(directory,name))),saved=JSON.parse(raw);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-native-reopen-'));
  try{
    const file=path.join(root,'state.json');
    fs.writeFileSync(file,raw,{flag:'wx'});
    const options={...saved.config,root,now:()=>saved.records.at(-1).task.deadlineAt,
      actionEntropy:{...saved.config.actionEntropy,draw(){throw Error('fresh entropy during recovery');}}};
    const reopened=new FileChangeDomain(options);
    assert.deepEqual(reopened.snapshot(),saved);
    assert.deepEqual(fs.readFileSync(file),raw);
    const world=saved.learner.world;
    const records=saved.records;
    assert.ok(records.every(r=>r.applied && typeof r.verdict.goalAchieved==='boolean'));
    for(const r of records){
      assert.equal(reopened.operations.get(r.operationId).attempts.length,1);
      assert.equal(r.information.attempts,reopened.operations.get(r.information.operationId)?.attempts.length??0);
    }
    // A forged original prediction must fail read-only. Preserve evidence on rejection.
    const last=records.at(-1);
    let forgedRuleCopies=0;
    if(saved.config.acquisitionRule){
      const info=last.information.decision, parent=last.priorDecision.id;
      const corrupted=JSON.parse(raw,(key,value)=>{
        if(value?.id===info.id && value.context?.verifiedAcquisition){
          value.context.verifiedAcquisition.source=parent;
          forgedRuleCopies++;
        }
        return value;
      });
      // Change *every* copy of the same receipt in the task and ledger. Equality
      // between persisted copies alone cannot detect this substitution.
      assert.ok(forgedRuleCopies>=2);
      assert.notEqual(info.context.verifiedAcquisition.source,parent);
      const bytes=JSON.stringify(corrupted);fs.writeFileSync(file,bytes);
      assert.throws(()=>new FileChangeDomain(options),/recover|invalid|checkpoint|inconsistent|contradict/i);
      assert.equal(fs.readFileSync(file,'utf8'),bytes);
    }
    const target=last.priorDecision;
    if(saved.config.byteChangeModel)target.context.windowForecast.joint.counts[0]++;
    else target.predictions[saved.config.scopes[0]]=.123456789;
    const forged=JSON.stringify(saved);
    fs.writeFileSync(file,forged);
    assert.throws(()=>new FileChangeDomain(options),/recover|invalid|checkpoint|inconsistent|contradict/i);
    assert.equal(fs.readFileSync(file,'utf8'),forged);
    reports.push({name,tasks:records.length,mode:options.mode,model:options.byteChangeModel??'independent',
      verified:records.filter(r=>r.verdict.goalAchieved).length,worldPresent:!!world,forgeryRejected:true,
      ...(forgedRuleCopies?{forgedRuleCopies,reconstructedRuleRejected:true}:{})});
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}
fs.writeFileSync(out,JSON.stringify({node:process.version,reports},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({node:process.version,checkpoints:reports.length,tasks:reports.reduce((s,r)=>s+r.tasks,0)}));
