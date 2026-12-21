// Restore all non-scrambled series through the same SQLite interface and
// re-derive the facts from native files without new action draws.
import {RecoveryJournal} from '../../../../src/runtime/file-paired-recovery-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';

const raw=JSON.parse(readFileSync(new URL('./prior.json',import.meta.url)));
const model=raw;
const mismatch={...raw,corpus:raw.corpus.split('').reverse().join('')};
const data=JSON.parse(readFileSync(new URL('inputs.json',import.meta.url)));
const dir=new URL('./traces/',import.meta.url);
const files=readdirSync(dir).filter(x=>!x.endsWith('-shuffle.json.gz')).sort();
assert.deepEqual(files,data.cases.flatMap(c=>data.arms.filter(m=>m!=='shuffle').map(m=>c.key+'-'+m+'.json.gz')).sort());
const n=4;
if(!process.argv[2]){
  const counts=[];
  await Promise.all(Array.from({length:n},async (_,i)=>{
    const p=fork(new URL(import.meta.url),[String(i)],{windowsHide:true});
    p.once('message',m=>counts.push(m));
    assert.equal((await once(p,'exit'))[0],0);
  }));
  const actions=counts.reduce((s,x)=>s+x,0);
  assert.equal(actions,files.length*96);
  console.log('Recovery, reopened',files.length,'SQLite series,',actions,'actions, no redraw.');
}else{
  let actions=0;
  for(const [i,name] of files.entries()){
    if(i%n!==Number(process.argv[2]))continue;
    const t=JSON.parse(gunzipSync(readFileSync(new URL(name,dir))));
    assert.equal(name,t.key+'-'+t.cfg.mode+'.json.gz');
    const root=mkdtempSync(join(tmpdir(),'paired-recover-'));
    const path=join(root,'events.db');
    let db=new DatabaseSync(path);
    try{
      const domain=new Map(),load=id=>domain.get(id);
      let j=RecoveryJournal.create(db,t.cfg,model);
      for(const [k,w] of t.windows.entries()){
        const a=JSON.parse(w.receipt),folder=join(root,String(k));
        mkdirSync(join(folder,'input'),{recursive:true});
        mkdirSync(join(folder,'artifacts'));
        writeFileSync(join(folder,'state.json'),JSON.stringify(w.saved));
        const row=w.saved.records[0];
        for(const role of ['s0','s1'])writeFileSync(join(folder,'input',role+'.txt'),
          Buffer.from(row.observation.files[role],'base64'));
        for(const [file,bytes] of Object.entries(w.artifacts)){
          assert.match(file,/^op1\.[a-f0-9]{64}\.json$/);
          writeFileSync(join(folder,'artifacts',file),bytes,{flag:'wx'});
        }
        const d=new FileChangeDomain({...w.saved.config,root:folder,now:()=>a.at+2000,
          actionEntropy:{...w.saved.config.actionEntropy,draw(){throw Error('new draw')}}});
        domain.set(a.id,d);
        assert.deepEqual(d.snapshot(),w.saved);
        assert.deepEqual(j.plan(a.order??0),a);
        assert.equal(j.bind(a,d),w.binding);
        assert.deepEqual(j.settle(a,d),w.result);
        if(k===32||k===95){
          db.close();
          db=new DatabaseSync(path);
          assert.throws(()=>RecoveryJournal.open(db,t.cfg,mismatch,load),/wrong/);
          j=RecoveryJournal.open(db,t.cfg,model,load);
          assert.deepEqual(j.settle(a,d),w.result);
          assert.equal(j.status().anchor,w.result.anchor);
          assert.equal(j.status().spent,w.result.state.spent);
        }
        actions+=w.saved.operations.records.find(o=>o.id===row.operationId).attempts.length;
      }
      assert.equal(j.status().stage,'done');
    }finally{
      db.close();
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
  process.send(actions);
}
