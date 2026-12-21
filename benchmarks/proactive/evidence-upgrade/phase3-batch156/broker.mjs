// Only this host can read evidence. The isolated reviewer receives a single
// request, no labels of its own and only requested, authenticated answers.
import {createHash} from 'node:crypto';
import {acceptsFileConfiguration,fileDigest} from '../../../../src/runtime/file-change-contract.ts';
import assert from 'node:assert/strict';

export function verify(raw, digest, query){
  if(raw.length!==1024||!digest||createHash('sha256').update(raw).digest('hex')!==digest)
    throw Error('detached evidence digest mismatch');
  const doc=JSON.parse(raw);
  const {operation,revision,artifact:a,bytes}=doc;
  if(operation!==query.operation||revision!==query.revision||a.operationId!==operation||
     !['valid-config-change.v1','file-inspection.v1'].includes(a.version)||fileDigest(bytes)!==a.digest)
    throw Error('wrong operation or version');
  const value=JSON.parse(Buffer.from(bytes,'base64').toString('utf8'));
  if(value.revision!==1||value.schema!=='config.v1'||value.unit!=='ms'||!Number.isSafeInteger(value.value)||value.value<0)
    throw Error('unverified configuration');
  const qualifies=acceptsFileConfiguration(bytes);
  if(a.version==='file-inspection.v1') {
    assert.equal(a.bytes,bytes);
    assert.equal(a.qualifies,qualifies);
  }
  return {operation,revision,qualifies};
}

export function reader(job, manifest, load){
  const allowed=new Map(job.available.map(x=>[x.operation,x.revision]));
  const used=new Set();
  return query=>{
    const {operation,revision}=query;
    if(!/^op1[.][0-9a-f]{64}$/.test(operation)||!allowed.has(operation)||allowed.get(operation)!==revision||
      used.has(operation)||used.size>=192||!Object.hasOwn(manifest,operation))throw Error('unbound or duplicate request');
    used.add(operation);
    return verify(load(operation),manifest[operation],query);
  };
}
