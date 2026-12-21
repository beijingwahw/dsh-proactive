// Independent replay of original acquired evidence. No cache/domain imports.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const digest=b=>createHash('sha256').update(b).digest('hex');
const bytes=x=>{assert.equal(typeof x,'string');const b=Buffer.from(x,'base64');assert.equal(b.toString('base64'),x);assert.ok(b.length<=65536);return b;};
const valid=b=>{try{const v=JSON.parse(b.toString('utf8'));return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;}catch{return false;}};
export function auditFileInspectionCache(state){
 const c=state.config,config=c.inspectionCache;
 if(config===undefined){assert.equal(state.inspectionCache,undefined);for(const r of state.records)assert.equal(r.information?.observation?.cache,undefined);return null;}
 assert.deepEqual(Object.keys(config).sort(),['maxAgeMs','maxEntries','mode','version']);assert.equal(config.version,'file-inspection-cache.v1');
 assert.ok(['reuse','bypass'].includes(config.mode));assert.ok(Number.isSafeInteger(config.maxAgeMs)&&config.maxAgeMs>=1&&config.maxAgeMs<=86400000);
 assert.ok(Number.isSafeInteger(config.maxEntries)&&config.maxEntries>=1&&config.maxEntries<=128);assert.equal(c.objective,'valid-config');assert.ok(c.information!==undefined);
 const ops=new Map(state.operations.records.map(o=>[o.id,o]));assert.equal(ops.size,state.operations.records.length);
 const applied=[],details=[];let entries=[],hits=0,misses=0,guardBytes=0,previousAt=-1;
 for(const r of state.records){
  assert.deepEqual((r.priorDecision??r.decision).context.inspectionCache,config);
  const info=r.information,o=info?.observation;if(!o)continue;
  assert.equal(o.version,'file-inspection.v1');assert.equal(o.taskId,r.task.id);assert.equal(o.decisionId,info.decision.id);assert.equal(o.operationId,info.operationId);
  assert.equal(info.decision.chosenModel,'inspect:'+o.scope);assert.ok(c.scopes.includes(o.scope));assert.ok(Number.isSafeInteger(o.at)&&o.at>=r.task.windowEnd&&o.at>=previousAt);previousAt=o.at;
  const op=ops.get(o.operationId);assert.ok(op);assert.deepEqual(op.identity,{tenantId:c.tenantId,instanceId:r.task.id,occurrence:'inspect-config-v1'});
  assert.equal(op.attempts.length,1);assert.equal(info.attempts,1);assert.ok(['tool-completed','effect-confirmed','goal-verified'].includes(op.state));assert.ok(!applied.includes(o.operationId));
  const b=bytes(o.bytes),hash=digest(b),accepted=valid(b);assert.equal(o.digest,hash);
  // Current task baseline is always rechecked; a prior goal label is irrelevant.
  assert.equal(o.qualifies,accepted&&hash!==digest(bytes(r.baseline[o.scope])));
  const key=JSON.stringify([c.tenantId,o.scope,'bounded-config.v1',hash]);
  const old=config.mode==='reuse'?entries.find(e=>e.key===key&&e.source.acquiredAt<=o.at&&e.source.expiresAt>=o.at):null;
  const source=old?old.source:{taskId:r.task.id,decisionId:info.decision.id,operationId:info.operationId,acquiredAt:o.at,expiresAt:o.at+config.maxAgeMs};
  assert.ok(Number.isSafeInteger(source.expiresAt));if(old)assert.equal(old.accepted,accepted);
  assert.deepEqual(o.cache,{version:'file-inspection-cache-receipt.v1',mode:config.mode,validator:'bounded-config.v1',tenantId:c.tenantId,scope:o.scope,digest:hash,accepted,disposition:old?'hit':'miss',source,
   guard:{method:'bounded-full-byte-read.v1',at:o.at,bytesRead:b.length}});
  entries=entries.filter(e=>e.source.expiresAt>=o.at);
  if(old)hits++;else{misses++;if(config.mode==='reuse')entries=[...entries.filter(e=>e.key!==key),{key,scope:o.scope,digest:hash,accepted,source}].slice(-config.maxEntries);}
  applied.push(o.operationId);guardBytes+=b.length;if(r.verdict)assert.equal(r.verdict.costs.information,.4);
  details.push({taskId:r.task.id,operationId:o.operationId,sourceOperationId:source.operationId,hit:!!old,accepted,qualifies:o.qualifies,bytesRead:b.length});
 }
 assert.deepEqual(state.inspectionCache,{version:'file-inspection-cache-state.v1',entries,appliedOperationIds:applied,hits,misses,guardBytes});
 return {hits,misses,guardReads:applied.length,guardBytes,details,queryTariffDiscount:0,goalReuse:false,independentlyReplayed:true};
}
