import { InspectionArchive } from '../../../../src/runtime/file-inspection-archive.ts';
import { InspectionExperiment as Treatment } from './experiment.ts';
// Restore already-verified files. No new source reads, random draws or actions.
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
const read=k=>JSON.parse(readFileSync(new URL(k+'.json',import.meta.url)));
const inventory=read('inventory'),tapes=read('protocol').tapes;
const prior=read('prior'),data=read('inputs');
const dir=new URL('traces/',import.meta.url);
const files=readdirSync(dir).sort(),n=5;
assert.deepEqual(files,[0,1,2,3].flatMap(p=>data.arms.map(m=>p+'-'+m+'.json.gz')).sort());
if(!process.argv[2]){
  let actions=0,reads=0;
  await Promise.all(Array.from({length:n},async(_,i)=>{
    const p=fork(new URL(import.meta.url),[String(i)],{windowsHide:true});
    p.on('message',m=>{actions+=m.actions;reads+=m.reads;});
    assert.equal((await once(p,'exit'))[0],0);
  }));
  assert.equal(actions,files.length*96*data.eligible.length);
  console.log({actions,reads,restored:files.length*4,redraws:0});
}else{
  let actions=0,reads=0;
  for(const [i,name] of files.entries()){
    if(i%n!==Number(process.argv[2]))continue;
    const t=JSON.parse(gunzipSync(readFileSync(new URL(name,dir))));
    assert.equal(name,t.panel+'-'+t.cfg.mode+'.json.gz');
    const root=mkdtempSync(join(tmpdir(),'b164-restore-'));
    const path=join(root,'queue.sqlite');
    let db=new DatabaseSync(path);
    try{
      const domains=new Map();
      const InspectionExperiment=Treatment;
      let archive;
      const authenticate=q=>archive.read(q);
      const cached=()=>new InspectionArchive(db,inventory,16,()=>{throw Error('repeated disclosure');});
      let queue=InspectionExperiment.create(db,t.cfg,prior,tapes[t.panel],authenticate);
      for(const [index,day] of t.days.entries()){
        if(index===64){
          const {proof,spec,operations}=t.audit;
          assert.deepEqual(queue.audit(),spec);
          let loads=0;
          archive=new InspectionArchive(db,inventory,16,op=>{
            loads++;
            return readFileSync(new URL('archive/'+op+'.json',import.meta.url));
          });
          for(const s of proof.steps)assert.deepEqual(archive.read(s.before.next),s.answer);
          assert.equal(loads,proof.steps.length);
          reads+=loads;
          assert.equal(loads,operations.records.length);
          db.close();
          db=new DatabaseSync(path);
          archive=cached();
          queue=InspectionExperiment.open(db,t.cfg,prior,tapes[t.panel],authenticate,id=>domains.get(id));
          queue.confirm(proof);
          queue.confirm(proof);
          const wrong=structuredClone(proof);
          wrong.decision.choice^=1;
          assert.throws(()=>queue.confirm(wrong));
        }
        const batch=JSON.parse(day.admission);
        assert.deepEqual(queue.plan(batch.plan.orders),batch);
        for(const [j,w] of day.windows.entries()){
          const a=batch.tasks[j];
          const folder=join(root,index+'-'+j);
          mkdirSync(join(folder,'input'),{recursive:true});
          mkdirSync(join(folder,'artifacts'));
          const r=w.saved.records[0];
          for(const role of ['s0','s1'])writeFileSync(join(folder,'input',role+'.txt'),
            Buffer.from(r.observation.files[role],'base64'));
          for(const [file,bytes] of Object.entries(w.artifacts)){
            assert.match(file,/^op1[.][a-f0-9]{64}[.]json$/);
            writeFileSync(join(folder,'artifacts',file),bytes,{flag:'wx'});
          }
          writeFileSync(join(folder,'state.json'),JSON.stringify(w.saved));
          const d=new FileChangeDomain({...w.saved.config,root:folder,now:()=>a.at+2000,
            actionEntropy:{...w.saved.config.actionEntropy,draw(){throw Error('redraw')}}});
          assert.deepEqual(d.snapshot(),w.saved);
          domains.set(a.id,d);
          assert.equal(queue.bind(a,j,d),w.binding);
          assert.deepEqual(queue.settle(a,j,d),w.fact);
          assert.deepEqual(queue.settle(a,j,d),w.fact);
          for(const op of w.saved.operations.records){
            assert.equal(op.attempts.length,1);
            if(op.id===r.operationId)actions++;else reads++;
          }
        }
        assert.deepEqual(queue.commit(batch.key),day.state);
        if(index===31||index===63||index===95){
          db.close();
          db=new DatabaseSync(path);
          if(index>=64)archive=cached();
          queue=InspectionExperiment.open(db,t.cfg,prior,tapes[t.panel],authenticate,id=>domains.get(id));
          assert.deepEqual(queue.commit(batch.key),day.state);
        }
        assert.deepEqual(queue.status(),day.status);
      }
    }finally{
      db.close();
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
  process.send({actions,reads});
}
