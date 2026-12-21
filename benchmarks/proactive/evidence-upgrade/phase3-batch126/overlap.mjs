import assert from 'node:assert/strict';
import {PairedStreamJournal} from '../../../../src/runtime/file-paired-journal.ts';
import {FileChangeDomain} from '../../../../src/runtime/file-change-domain.ts';
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,resolve,join} from 'node:path';
import {gunzipSync} from 'node:zlib';

const inputs=JSON.parse(readFileSync(new URL('./inputs.json',import.meta.url)));
const rows=[];
for(const {key} of inputs.cases){
  const t=JSON.parse(gunzipSync(readFileSync(new URL('./traces/'+key+'-blend.json.gz',import.meta.url))));
  const domains=new Map();
  let state;
  const write=x=>{state=x};
  const journal=new PairedStreamJournal(t.cfg,write);
  assert.throws(()=>journal.auditChanges(),/incomplete/);
  for(const w of t.windows){
    const a=JSON.parse(w.receipt);
    assert.deepEqual(journal.plan(a.at),a);
    const root=mkdtempSync(join(tmpdir(),'b126-overlap-'));
    try{
      const {saved,artifacts}=w;
      mkdirSync(join(root,'input'));mkdirSync(join(root,'artifacts'));
      for(const s of ['s0','s1']){
        writeFileSync(join(root,'input',s+'.txt'), Buffer.from(saved.records[0].observation.files[s],'base64'));
      }
      for(const [id,bytes] of Object.entries(artifacts)){
        assert.match(id,/^op1\.[0-9a-f]{64}\.json$/);
        writeFileSync(join(root,'artifacts',id),bytes);
      }
      writeFileSync(join(root,'state.json'),JSON.stringify(saved));
      const d=new FileChangeDomain({...saved.config,root,now:()=>a.deadlineAt,
        actionEntropy:{...saved.config.actionEntropy,draw:()=>{throw Error('redraw')}}});
      domains.set(a.id,d);
      assert.deepEqual(journal.settle(a,d),w.result);
    }finally{
      assert.equal(dirname(resolve(root)),resolve(tmpdir()));
      rmSync(root,{recursive:true,force:true});
    }
  }
  const report=journal.auditChanges();
  const open=x=>new PairedStreamJournal(t.cfg,write,x,id=>domains.get(id));
  assert.deepEqual(open(state).auditChanges(),report);
  if(!rows.length){
    const broken=structuredClone(state);
    broken.rows[33].admission.actionLaw.base=null;
    assert.throws(()=>open(broken));
  }
  assert.equal(report.policyReturnIdentifiable,false);
  rows.push({key,report});
}
const dst=new URL('./overlap.json',import.meta.url);
if(process.argv[2]==='--record')writeFileSync(dst,JSON.stringify(rows,null,2),{flag:'wx'});
else assert.deepEqual(rows,JSON.parse(readFileSync(dst)));
console.log('verified',rows.length,'full histories');
