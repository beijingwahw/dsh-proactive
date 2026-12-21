// Verify replay from stored original receipts and the native domain journal.
// No input regeneration, no fresh actions, no draws.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {TrialHost} from '../../../../src/runtime/file-paired-trial-host.ts';
import {gunzipSync} from 'node:zlib';
import {readFileSync, writeFileSync, mkdirSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join, dirname} from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=new URL('./traces/',import.meta.url);
const data=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url)));
const prior=JSON.parse(readFileSync(new URL('../phase3-batch147/prior.json',import.meta.url)));
const names=data.cases.flatMap(c=>['trial','free','keep','expire'].map(m=>c.key+'-'+m+'.json.gz')).sort();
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
    assert.match(name,/^[a-f0-9]{16}-(trial|free|keep|expire)\.json\.gz$/);
    const t=JSON.parse(gunzipSync(readFileSync(new URL(name,dir))));
    assert.equal(name,t.key+'-'+t.cfg.mode+'.json.gz');
    const host=new TrialHost(t.cfg,prior);
    const c=data.cases.find(x=>x.key===t.key);
    for(const [i,w] of t.windows.entries()){
      const at=10000+3000*i;
      const admission=JSON.parse(w.receipt);
      const coin=i>=31&&i<=91&&i%4===3?c.coins[(i-31)/4]:0;
      assert.deepEqual(host.plan(at,i<32?c.swaps[i]:0,coin),admission);
      assert.deepEqual(host.plan(at,1,0),admission); // retry admission cannot redraw
      const {saved,artifacts}=w;
      const root=mkdtempSync(join(tmpdir(),'b148-restore-'));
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
        if(i===31||i===63||i===95){
          assert.throws(()=>host.bind({...admission,rank:1-admission.rank},d),/unbound/);
          assert.throws(()=>host.bind({...admission,tenantId:'different'},d),/unbound/);
          const wrong=new TrialHost({...t.cfg,tenantId:'other'},prior);
          const mismatch=wrong.plan(t.cfg.firstAt,0,0);
          assert.throws(()=>wrong.bind(mismatch,d),/unbound/);
          checkpoints++;
        }
        assert.throws(()=>host.prepare(admission,d),/no original/);
        assert.equal(host.bind(admission,d),w.binding);
        const intent=host.prepare(admission,d);
        assert.deepEqual(intent,JSON.parse(w.intent));
        assert.deepEqual(host.prepare(admission,d),intent);
        const bad=structuredClone(intent);
        bad.source.operationId+='x';
        assert.throws(()=>host.commit(bad),/changed observation/);
        if(intent.feedback.quote){
          const changed=structuredClone(intent);
          changed.feedback.quote.read=!changed.feedback.quote.read;
          assert.throws(()=>host.commit(changed),/changed observation/);
        }
        assert.deepEqual(host.commit(intent),w.result);
        assert.throws(()=>host.commit(intent),/missing or changed/);
        assert.throws(()=>host.bind(admission,d),/unbound/);
        assert.deepEqual(d.snapshot(),saved);
        assert.deepEqual(readdirSync(join(root,'artifacts')).sort(),Object.keys(artifacts).sort());
        windows++;actions+=saved.operations.records.find(o=>o.id===row.operationId).attempts.length;
      }finally{
        assert.equal(dirname(resolve(root)),resolve(tmpdir()));
        rmSync(root,{recursive:true,force:true});
      }
    }
  }
  process.send({windows,checkpoints,actions});
}
