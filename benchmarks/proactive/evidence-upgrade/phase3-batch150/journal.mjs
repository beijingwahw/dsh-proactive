// Crash boundaries on the same native operation. No simulated success label.
import {ReferenceJournal} from '../../../../src/runtime/file-paired-reference-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

const prior=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const dir=new URL('./path-traces/',import.meta.url);
const files=readdirSync(dir).filter(x=>x.endsWith('-guard.json.gz')).sort();
let t;
for(const name of files){
  const x=JSON.parse(gunzipSync(readFileSync(new URL(name,dir))));
  if(x.windows.some(w=>w.result.state.source==='inspection'&&w.result.fact.hit)){t=x;break;}
}
assert.ok(t);
const cfg=t.cfg;
const paid=t.windows.findIndex(w=>w.result.state.source==='inspection'&&w.result.fact.hit);
const domains=new Map();
const root=mkdtempSync(join(tmpdir(),'reference-crash-'));
const dbPath=join(root,'ledger.sqlite');
let db=new DatabaseSync(dbPath);
const load=id=>{assert.ok(domains.has(id));return domains.get(id)};
function reopen(){
  db.close();
  db=new DatabaseSync(dbPath);
  return ReferenceJournal.open(db,cfg,prior,load);
}
try{
  assert.throws(()=>ReferenceJournal.open(db,cfg,prior,load));
  let j=ReferenceJournal.create(db,cfg,prior);
  assert.throws(()=>ReferenceJournal.create(db,cfg,prior));
  for(let i=0;i<=95;i++){
    const w=t.windows[i];
    const a=JSON.parse(w.receipt);
    const path=join(root,String(i));
    mkdirSync(path);mkdirSync(join(path,'input'));mkdirSync(join(path,'artifacts'));
    const r=w.saved.records[0];
    for(const s of ['s0','s1'])writeFileSync(join(path,'input',s+'.txt'),Buffer.from(r.observation.files[s],'base64'));
    for(const [file,v] of Object.entries(w.artifacts)){
      assert.match(file,/^op1\.[0-9a-f]{64}\.json$/);
      writeFileSync(join(path,'artifacts',file),v);
    }
    writeFileSync(join(path,'state.json'),JSON.stringify(w.saved));
    const d=new FileChangeDomain({...w.saved.config,root:path,now:()=>a.at+2000,
      actionEntropy:{...w.saved.config.actionEntropy,draw(){throw Error('redraw')}}});
    domains.set(a.id,d);
    const steps=[
      [x=>x.plan(a.base.order??0,a.base.coin??0),a],
      [x=>x.bind(a,d),w.binding],
      [x=>x.settle(a,d),w.result],
    ];
    for(const [step,expected] of steps){
      if(i===paid){
        // A read-only connection models a storage failure before commit.
        db.exec('PRAGMA query_only=ON');
        assert.throws(()=>step(j));
        db.exec('PRAGMA query_only=OFF');
        assert.throws(()=>step(j),/reopen/);
        j=reopen();
        const stale=ReferenceJournal.open(db,cfg,prior,load);
        step(j); // committed but acknowledgement lost
        assert.throws(()=>step(stale),/stale/);
        j=reopen();
      }
      assert.deepEqual(step(j),expected);
    }
    assert.deepEqual(d.snapshot(),w.saved);
    if(i===paid){
      assert.equal(j.status().spent,w.result.state.spent);
      assert.equal(w.result.fact.hit,true);
      assert.equal(w.result.state.label,false);
      assert.equal(w.saved.operations.records.length,2);
      assert.ok(w.saved.operations.records.every(r=>r.attempts.length===1));
      assert.throws(()=>j.settle(a,domains.values().next().value));
      assert.throws(()=>j.settle({...a,previous:'forged'},d));
      j=reopen();
      assert.deepEqual(j.settle(a,d),w.result);
    }
  }
  j=reopen();
  const last=t.windows[95].result;
  assert.deepEqual(j.status(),{cursor:96,stage:'done',anchor:last.anchor,spent:last.state.spent});
  assert.throws(()=>ReferenceJournal.open(db,{...cfg,mode:'free'},prior,load));
  assert.throws(()=>ReferenceJournal.open(db,cfg,{...prior,corpus:'a'.repeat(64)},load));
  assert.throws(()=>ReferenceJournal.open(db,cfg,prior,()=>domains.values().next().value));
  db.exec('BEGIN');
  db.exec('DELETE FROM reference_events WHERE seq=(SELECT max(seq) FROM reference_events)');
  assert.throws(()=>ReferenceJournal.open(db,cfg,prior,load));
  db.exec('ROLLBACK');
  db.exec("UPDATE reference_events SET payload='{}' WHERE seq=3");
  assert.throws(()=>ReferenceJournal.open(db,cfg,prior,load));
  console.log('Read-only failures and lost acknowledgements at all three stages, stale writers, conflicting receipts and damaged replay rejected or recovered.',paid);
}finally{
  db.close();
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));
  rmSync(root,{recursive:true,force:true});
}
