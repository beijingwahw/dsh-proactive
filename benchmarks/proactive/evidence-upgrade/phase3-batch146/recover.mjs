// Verify replay from stored original receipts and the native domain journal.
// No input regeneration, no fresh actions, no draws.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {reviewPlan} from '../../../../src/runtime/file-paired-review.ts';
import {fileDigest,acceptsFileConfiguration} from '../../../../src/runtime/file-change-contract.ts';
import {gunzipSync} from 'node:zlib';
import {readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join, dirname} from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=new URL('./traces/',import.meta.url);
const data=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url)));
const names=data.cases.map(c=>c.key+'.json.gz').sort();
const expected=names.length;
assert.ok(expected>0);
assert.deepEqual(names,readdirSync(dir).sort());
const workers=5;
const shard=process.argv[2];
if(shard===undefined){
  let windows=0,checkpoints=0,actions=0;
  await Promise.all(Array.from({length:workers},async(_,k)=>{
    const p=fork(new URL(import.meta.url),[String(k)],{windowsHide:true});
    p.on('message',m=>{windows+=m.windows;checkpoints+=m.checkpoints;actions+=m.actions});
    const [code]=await once(p,'exit');assert.equal(code,0);
  }));
  assert.equal(windows,expected*96);
  assert.equal(checkpoints,expected*3);
  assert.equal(actions,expected*96);
  console.log(JSON.stringify({node:process.version,windows,checkpoints,actions,redraws:0}));
}else{
  let windows=0,checkpoints=0,actions=0;
  for(const [index,name] of names.entries()){
    if(index%workers!==Number(shard))continue;
    assert.match(name,/^[a-f0-9]{16}\.json\.gz$/);
    const t=JSON.parse(gunzipSync(readFileSync(new URL(name,dir))));
    assert.equal(name,t.key+'.json.gz');
    const facts=[],labels=[];
    const c=data.cases.find(x=>x.key===t.key);
    for(const [i,w] of t.windows.entries()){
      const at=10000+3000*i;
      const admission=JSON.parse(w.receipt);
      if(i===32){
        for(const {receipt,result} of t.review.rounds){
          const plan=reviewPlan(structuredClone(facts),structuredClone(labels));
          assert.deepEqual(plan,JSON.parse(receipt));
          assert.equal(result.index,plan.selected);
          const f=facts[result.index],role=1-f.role;
          const bytes=t.windows[result.index].saved.records[0].observation.files['s'+role];
          assert.deepEqual(result,{index:result.index,id:f.id,role,digest:fileDigest(bytes),hit:acceptsFileConfiguration(bytes)});
          labels.push({index:result.index,hit:result.hit});
        }
        const plan=reviewPlan(facts,labels);
        assert.deepEqual(plan,JSON.parse(t.review.receipt));
        assert.equal(plan.selected,null);
        assert.equal(plan.rank,t.review.rank);
      }
      assert.equal(admission.rank,i<32?c.swaps[i]:t.review.rank);
      assert.equal(admission.id,t.cfg.series+'-'+i);
      const {saved,artifacts}=w;
      const root=mkdtempSync(join(tmpdir(),'b146-restore-'));
      try{
        mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
        const row=saved.records[0];
        for(const role of ['s0','s1']){
          writeFileSync(join(root,'input',role+'.txt'),Buffer.from(row.observation.files[role],'base64'));
        }
        for(const [filename,raw] of Object.entries(artifacts)){
          assert.match(filename,/^op1\.[a-f0-9]{64}\.json$/);
          writeFileSync(join(root,'artifacts',filename),raw,{flag:'wx'});
        }
        writeFileSync(join(root,'state.json'),JSON.stringify(saved));
        const d=new FileChangeDomain({...saved.config,root,now:()=>at+2000,
          actionEntropy:{...saved.config.actionEntropy,draw:()=>{throw Error('no fresh action draws during replay')}}});
        assert.deepEqual(d.snapshot(),saved);
        assert.deepEqual(JSON.parse(w.before),[row.priorDecision,row.information.decision]);
        assert.deepEqual(JSON.parse(w.decision),row.decision);
        assert.deepEqual(admission.ordered,saved.config.scopes);
        if(i<32)facts.push({id:row.decision.id,role:['s0','s1'].indexOf(row.decision.chosenModel),hit:row.verdict.goalAchieved});
        assert.deepEqual(d.snapshot(),saved);
        assert.deepEqual(readdirSync(join(root,'artifacts')).sort(),Object.keys(artifacts).sort());
        if((i+1)%32===0){
          assert.equal(facts.length,32);
          checkpoints++;
        }
        windows++;actions+=saved.operations.records.find(o=>o.id===row.operationId).attempts.length;
      }finally{
        assert.equal(dirname(resolve(root)),resolve(tmpdir()));
        rmSync(root,{recursive:true,force:true});
      }
    }
  }
  process.send({windows,checkpoints,actions});
}
