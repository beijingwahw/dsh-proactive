import { InspectionArchive } from '../../../../src/runtime/file-inspection-archive.ts';
import { archiveKey } from '../../../../src/runtime/file-inspection-transfer.ts';
import { RescueAudit } from '../../../../src/runtime/file-inspection-audit.ts';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
const protocol='a'.repeat(64),stream='d'.repeat(16);
const items=[-1,1].map((sign,j)=>({...archiveKey(protocol,stream,48+j,1),sign,index:48+j,stream:0,probability:500000}));
const blobs=items.map(({operation,revision},j)=>Buffer.from(JSON.stringify({
  operation,revision,raw:'status: up\nresponseTime: '+[1001,1000][j]+'\n'}).padEnd(1024)));
const inventory={protocol,entries:Object.fromEntries(items.map(({operation,revision},j)=>[
  operation,{revision,normalizer:2000,sha:createHash('sha256').update(blobs[j]).digest('hex')}]))};
const db=new DatabaseSync(':memory:');
let count=0;
const open=()=>new InspectionArchive(db,inventory,2,op=>{
  count++;
  return blobs[items.findIndex(q=>q.operation===op)];
});
const first=open();
const stale=open();
const review=new RescueAudit(items,'complete',2);
const q=review.status().next;
const w=first.read(q);
assert.equal(w.qualifies,false);
assert.throws(()=>stale.read(q));
assert.equal(count,1);
// Simulate death after a durable effect but before delivering the receipt.
const after=open();
const second=new RescueAudit(items,'complete',2);
assert.deepEqual(after.read(second.status().next),w);
assert.deepEqual(after.snapshot(),first.snapshot());
const next=second.accept(w).next;
assert.equal(after.read(next).qualifies,true);
assert.equal(count,2);
assert.throws(()=>after.read({...next,revision:q.revision}));
assert.throws(()=>new InspectionArchive(db,inventory,1,()=>blobs[0]));
db.prepare('UPDATE archive_bytes SET raw=? WHERE operation=?').run(blobs[1],q.operation);
assert.throws(open);
db.close();
const missing=new DatabaseSync(':memory:');
const interrupted=new InspectionArchive(missing,inventory,1,()=>{throw Error('unavailable');});
assert.throws(()=>interrupted.read(q));
const restored=new InspectionArchive(missing,inventory,1,()=>{count++;return blobs[0];});
assert.equal(restored.snapshot().records[0].state,'outcome-unknown');
assert.throws(()=>restored.read(q));
assert.throws(()=>restored.read(next));
assert.equal(count,2);
missing.close();
console.log('Checked archive restart, stale writer, conflicting source, missing evidence and exhausted quota.');
