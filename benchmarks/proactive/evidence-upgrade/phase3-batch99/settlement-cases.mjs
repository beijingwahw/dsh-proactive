import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {OperationLedger,operationId} from '../../../../src/runtime/operation-ledger.ts';
import {ExecutionContextManager} from '../../../../src/runtime/execution-context.ts';
import {InvocationGateway,InvocationDeniedError,ManifestPolicyEngine,DurableIdempotencyStore,createEffectManifest} from '../../../../src/runtime/invocation-gateway.ts';
import {DurableReconciliationJournal,InMemoryRedactedAuditSink} from '../../../../src/runtime/audit-store.ts';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gateway-settlement-'));
const results=[];
const identity={tenantId:'team-a',instanceId:'review-week',occurrence:'publication'};
const id=operationId(identity);
const contexts=new ExecutionContextManager();
const context=contexts.issue({scope:'tenant',tenantId:'team-a',principal:{kind:'agent',id:'fixture'},
  capabilities:['tool:invoke:review'],budget:{tokens:0,cost:.25,wallClockMs:0},audience:'tool-execute',purpose:'verification'});
function open(root,mode,prior,portFailure) {
  let checkpoint=prior;
  const settlements=[];
  const operations=new OperationLedger({persist:snapshot=>{
    if(mode==='fail' && snapshot.records.some(r=>r.state!=='in-flight')) throw Error('checkpoint write failed');
    checkpoint=structuredClone(snapshot);
  }});
  if(prior) operations.restore(prior);
  const audit=new InMemoryRedactedAuditSink();
  const reconciliation=new DurableReconciliationJournal(path.join(root,'reconcile.jsonl'));
  reconciliation.recoverOperationFacts(operations);
  const idempotency=new DurableIdempotencyStore({path:path.join(root,'idempotency.jsonl')});
  if(portFailure==='cache') idempotency.complete=()=>{throw Error('cache unavailable');};
  if(portFailure==='audit') {
    const append=audit.append.bind(audit);
    audit.append=record=>{if(record.phase==='outcome') throw Error('audit unavailable'); append(record);};
  }
  const gateway=new InvocationGateway({operations,contexts,policy:new ManifestPolicyEngine(),audit,
    reconciliation,
    idempotency,
    budget:{reserve:({decisionId})=>({id:decisionId,settle:outcome=>settlements.push(outcome)})}});
  return {gateway,operations,settlements,audit,checkpoint:()=>checkpoint};
}
async function run(kind,method) {
  const root=path.join(dir,kind+'-'+method);
  const req={tool:'review',args:{window:'week-1'},manifest:createEffectManifest('review',{budget:{tokens:0,cost:.25,wallClockMs:0}}),
    context,generation:1,operation:identity};
  const unknown=kind.startsWith('unknown');
  const effectFile=path.join(root,'independent-domain-effect');
  let app=open(root,'fail'), calls=0;
  const handler=()=>{
    calls++;
    if(kind==='effect' || kind==='unknown-after-write') fs.appendFileSync(effectFile,'write\n');
    if(unknown) throw Error('connection lost');
    if(kind==='effect') throw new InvocationDeniedError('AUDIT_UNAVAILABLE','committed acknowledgement',{effectCommitted:true});
    return {status:'skipped'};
  };
  const invoke=async()=>app.gateway[method](req,handler);
  const err=await invoke().then(()=>null,e=>e);
  assert.equal(err?.code,'IDEMPOTENCY_UNAVAILABLE');
  assert.equal(err.effectCommitted,kind==='effect');
  const expected=kind==='effect'?'effect-confirmed':unknown?'outcome-unknown':'tool-completed';
  assert.equal(app.operations.get(id).state,expected);
  assert.equal(app.checkpoint().records[0].state,'in-flight');
  const lease=app.operations.get(id).attempts[0].id;
  assert.deepEqual(app.settlements,[unknown?'failed':'committed'],'settle after projection failure');
  const outcomes=app.audit.records().filter(r=>r.phase==='outcome');
  assert.equal(outcomes.length,1);
  assert.equal(outcomes[0].outcome,unknown?'indeterminate':'committed');
  app=open(root,'healthy',app.checkpoint());
  assert.equal(app.operations.get(id).state,expected,'recover exact checkpoint fact before replay');
  assert.equal(app.operations.get(id).attempts[0].id,lease);
  if(kind==='skipped') assert.deepEqual(await invoke(),{status:'skipped'});
  else await assert.rejects(invoke(),e=>e.code==='IDEMPOTENCY_CONFLICT');
  assert.equal(calls,1);
  const expectedEffects=Number(kind==='effect' || kind==='unknown-after-write');
  assert.equal(fs.existsSync(effectFile)?fs.readFileSync(effectFile,'utf8'):'','write\n'.repeat(expectedEffects));
  assert.deepEqual(app.settlements,[]);
  assert.equal(app.operations.get(id).attempts.length,1);
  const snapshot=app.checkpoint();
  if(!unknown) assert.equal(snapshot.records[0].state,expected);
  results.push({method,kind,handlerCalls:calls,independentlyObservedWrites:expectedEffects,recovered:expected});
}
async function skippedWithTwoFailedStores(port) {
  const root=path.join(dir,'two-failures-'+port);
  const app=open(root,'fail',undefined,port);
  const request={tool:'review',args:{},manifest:createEffectManifest('review'),context,generation:1,operation:identity};
  const error=await app.gateway.invoke(request,()=>({status:'skipped'})).then(()=>null,e=>e);
  assert.ok(error instanceof InvocationDeniedError);
  assert.equal(error.effectCommitted,false,'a skipped tool cannot attest a domain effect');
  assert.equal(error.executionNotStarted,false);
  assert.deepEqual(app.settlements,['committed']);
  const rows=fs.readFileSync(path.join(root,'reconcile.jsonl'),'utf8').trimEnd().split('\n').map(JSON.parse);
  assert.ok(rows.every(row=>row.effectStatus==='unknown'));
  if(port==='cache') assert.equal(app.audit.records().filter(r=>r.phase==='outcome').length,1);
  const restarted=open(root,'healthy',app.checkpoint());
  assert.equal(restarted.operations.get(id).state,'tool-completed');
  let calls=0;
  const replay=restarted.gateway.invoke(request,()=>{calls++;return {status:'repeated'};});
  if(port==='cache') await assert.rejects(replay,e=>e.code==='IDEMPOTENCY_CONFLICT');
  else assert.deepEqual(await replay,{status:'skipped'});
  assert.equal(calls,0);
}
try {
  const failures=[];
  for(const method of ['invoke','invokeSync']) for(const kind of ['skipped','effect','unknown-before-write','unknown-after-write']) {
    try {await run(kind,method);} catch(e) {failures.push(method+'/'+kind+' '+e.message);}
  }
  for(const port of ['cache','audit']) {
    try {await skippedWithTwoFailedStores(port);} catch(e) {failures.push('two failed stores/'+port+' '+e.message);}
  }
  if(failures.length) throw Error(failures.join('\n'));
  console.log(JSON.stringify(results,null,2));
  console.log('passed 8 single-checkpoint failures and 2 combined storage failures');
} finally {fs.rmSync(dir,{recursive:true,force:true});}
