// Exercise a durable host journal against an actual held-out trajectory,
// including the pending-admission and settled crash boundaries.
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {openSync,writeFileSync,readFileSync,fsyncSync,closeSync,renameSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';

const cohort=process.env.PAIRED_REPLAY??'original';
const targets={
  original:['./','traces',null],
  risk:['./','traces-risk',['risk']],
  calibrated:['./','traces-calibrated',['calibrated-risk']],
  robust:['../phase3-batch145/','traces',null]
};
assert.ok(Object.hasOwn(targets,cohort));
const [prefix,folder,modes]=targets[cohort];
const input=JSON.parse(readFileSync(new URL(prefix+'inputs.json',import.meta.url)));
const arms=modes??input.arms;
let commits=0,restarts=0,replayed=0;
for(const mode of arms){
  const t=JSON.parse(gunzipSync(readFileSync(new URL(prefix+folder+'/'+input.cases[0].key+'-'+mode+'.json.gz',import.meta.url))));
  assert.equal(t.cfg.mode,mode);
  const base=mkdtempSync(join(tmpdir(),'b142-journal-'));
  try{
    const path=join(base,'journal.json');
    const save=s=>{
      const file=path+'.next';
      const fd=openSync(file,'wx');
      try{writeFileSync(fd,JSON.stringify(s));fsyncSync(fd)}finally{closeSync(fd)}
      renameSync(file,path);
      commits++;
    };
    const read=()=>JSON.parse(readFileSync(path));
    const domains=new Map();
    const reopen=()=>{
      restarts++;
      return new PairedStreamJournal(t.cfg,save,read(),id=>{
        replayed++;
        assert.ok(domains.has(id));return domains.get(id);
      });
    };
    let journal=new PairedStreamJournal(t.cfg,save);
    for(const [i,w] of t.windows.entries()){
      const expected=JSON.parse(w.receipt);
      const a=journal.plan(expected.at);
      assert.deepEqual(a,expected);
      if(i===1||i===32||i===65){
        journal=reopen();
        assert.deepEqual(journal.plan(expected.at),a);
      }
      const {saved,artifacts}=w;
      const root=join(base,String(i));
      mkdirSync(root);mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
      for(const role of ['s0','s1']){
        const raw=saved.records[0].observation.files[role];
        writeFileSync(join(root,'input',role+'.txt'),Buffer.from(raw,'base64'));
      }
      for(const [name,raw] of Object.entries(artifacts)){
        assert.match(name,/^op1\.[a-f0-9]{64}\.json$/);
        writeFileSync(join(root,'artifacts',name),raw);
      }
      writeFileSync(join(root,'state.json'),JSON.stringify(saved));
      const d=new FileChangeDomain({...saved.config,root,now:()=>a.deadlineAt,
        actionEntropy:{...saved.config.actionEntropy,draw:()=>{throw Error('redraw')}}});
      domains.set(a.id,d);
      assert.deepEqual(journal.settle(a,d),w.result);
      assert.deepEqual(journal.settle(a,d),w.result);
      if((i+1)%32===0){
        assert.deepEqual(read().model,t.checkpoints[(i+1)/32-1]);
        journal=reopen();
        assert.deepEqual(journal.settle(a,d),w.result);
      }
      assert.deepEqual(d.snapshot(),saved);
    }
    assert.throws(()=>journal.plan(298000));
    assert.equal(read().rows.length,96);
  }finally{
    assert.equal(dirname(resolve(base)),resolve(tmpdir()));
    rmSync(base,{recursive:true,force:true});
  }
}
assert.equal(commits,192*arms.length);
assert.equal(restarts,6*arms.length);
assert.equal(replayed,290*arms.length);
console.log(JSON.stringify({commits,restarts,replayed}));
