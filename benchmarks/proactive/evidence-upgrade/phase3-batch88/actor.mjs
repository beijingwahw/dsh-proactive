import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {CounterfactualDecisionLedger} from '../../../../src/runtime/counterfactual-decision-ledger.ts';
import {OperationLedger,operationBinding,operationId} from '../../../../src/runtime/operation-ledger.ts';
import {declarationStatus} from '../../../../src/runtime/release-triage.ts';
import {selectReview,SKIP_REVIEW} from '../../../../src/runtime/selective-release-review.ts';

const sha=b=>createHash('sha256').update(b).digest('hex');
const paid=[];
let settings, operations, clock=0, ordinal=0, count=0, anchor=null, pending;
const idOf=(d,ref)=>({tenantId:settings.tenant,instanceId:d.nodeId,occurrence:'review/'+ref.name+'@'+ref.version});
const bound=(w,ref)=>operationBinding('read-release-manifest',{provider:settings.provider,upstream:w.version,consumer:ref});
const read=p=>JSON.parse(fs.readFileSync(p));
const journal=i=>'journal/'+String(i).padStart(5,'0')+'.json';

function input(w){
  const plan=selectReview(w,paid,{arm:settings.arm,price:settings.price,ordinal:w.evaluation?ordinal+1:0,remaining:w.remaining});
  const candidates=[...w.candidates.map(c=>c.name),SKIP_REVIEW];
  return {nodeId:settings.provider+'/'+w.at,taskType:'weekly-release-review',chosenModel:plan.chosen,candidates,
    policyVersion:'selective-release-review.v1/'+settings.arm,predictions:plan.predictions,
    behaviorProbabilities:Object.fromEntries(candidates.map(n=>[n,Number(n===plan.chosen)])),
    budget:{tokens:0,cost:settings.price,wallClockMs:60000},context:{tenant:settings.tenant,provider:settings.provider,
      window:w,price:settings.price,ordinal:w.evaluation?ordinal+1:0,reason:plan.reason,globalOrigins:plan.globalOrigins,localOrigins:plan.localOrigins}};
}
function verdict(d,ref,lease,raw){
  assert.ok(raw.length>0 && raw.length<=65536);assert.equal(sha(raw),ref.digest);
  const doc=JSON.parse(raw);assert.deepEqual([doc.name,doc.version],[ref.name,ref.version]);
  const range=doc.dependencies?.[settings.provider]??null, w=d.context.window;
  return {schema:'paid-declaration.v1',tenant:settings.tenant,upstream:w.version,provider:settings.provider,
    ref,range,status:declarationStatus(range,w.version),sourceDecision:d.id,operation:lease.operationId,attempt:lease.attemptId};
}
function appendHistory(d,goal){
  if(goal)paid.push({receipt:d.id,consumer:goal.ref.name,version:goal.ref.version,range:settings.arm==='erased'?null:goal.range,
    offered:d.context.window.candidates.map(c=>c.name),evaluation:d.context.window.evaluation});
  if(d.context.window.evaluation)ordinal++;
  count++;
}
function recover(expected){
  assert.equal(fs.readdirSync('journal').length,expected);
  const records=[],ids=new Set();
  for(let i=0;i<expected;i++){
    const raw=fs.readFileSync(journal(i)),row=JSON.parse(raw),d=row.decision,w=d.context.window;
    assert.equal(row.previous,anchor);assert.equal(d.at,w.at);
    const {id,at,...saved}=d;
    assert.ok(!ids.has(id));ids.add(id);
    assert.deepEqual(read('decisions/'+id+'.json'),d);assert.deepEqual(saved,input(w));
    let result=null;
    if(d.chosenModel===SKIP_REVIEW){
      assert.deepEqual(row.outcome,{kind:'not-executed'});assert.equal(row.operation,null);assert.equal(row.manifest,null);
      assert.ok(!fs.existsSync('goals/'+id+'.json'));
    }else{
      const ref=w.candidates.find(c=>c.name===d.chosenModel),op=row.operation,attempt=op.attempts[0];
      assert.equal(op.id,operationId(idOf(d,ref)));assert.equal(op.binding,bound(w,ref));
      assert.equal(op.state,'tool-completed');assert.equal(attempt.receiptId,id);assert.equal(attempt.evidence,ref.digest);
      result=verdict(d,ref,{operationId:op.id,attemptId:attempt.id},Buffer.from(row.manifest,'base64'));
      const goalRaw=fs.readFileSync('goals/'+id+'.json');
      assert.deepEqual(JSON.parse(goalRaw),result);
      assert.deepEqual(row.outcome,{kind:'tool-completed',status:result.status,goalDigest:sha(goalRaw)});
      records.push(op);
    }
    anchor=sha(raw);appendHistory(d,result);
  }
  assert.equal(fs.readdirSync('decisions').length,count);
  assert.equal(fs.readdirSync('goals').length,paid.length);
  operations.restore({version:1,records});
}
function finish(encoded,waitingMs){
  const t=performance.now(), {d,ref,lease,reasoningMs,ledger}=pending;
  let goal=null, operation=null, outcome={kind:'not-executed'};
  if(ref){
    goal=verdict(d,ref,lease,Buffer.from(encoded,'base64'));
    operation=operations.finish(lease.operationId,lease.attemptId,'tool-completed',ref.digest,d.id);
    const target='goals/'+d.id+'.json';
    fs.writeFileSync(target,JSON.stringify(goal),{flag:'wx'});
    const bytes=fs.readFileSync(target);assert.deepEqual(JSON.parse(bytes),goal);
    outcome={kind:'tool-completed',status:goal.status,goalDigest:sha(bytes)};
  }
  const costs={reasoningMs,waitingMs,actionMs:ref?performance.now()-t:0,tokens:0,money:null};
  const hit=goal?.status==='excluded';
  ledger.settle(d.taskType,{nodeId:d.nodeId,modelId:d.chosenModel,quality:Number(hit),success:hit,
    evidenceKind:outcome.kind,costs},d.id);
  const settled=ledger.snapshot().records[0];
  const record={previous:anchor,decision:d,outcome,operation,manifest:encoded,costs,settled};
  const file=journal(count);
  fs.writeFileSync(file,JSON.stringify(record),{flag:'wx'});anchor=sha(fs.readFileSync(file));
  appendHistory(d,goal);pending=null;
  return {anchor,count};
}
function handle(m){
  if(m.stage==='open'){
    assert.ok(!settings);settings=m;operations=new OperationLedger({now:()=>clock});recover(m.completed);
    return {count,anchor};
  }
  if(m.stage==='choose'){
    assert.ok(!pending);clock=m.window.at;
    const t=performance.now();
    // Each one-shot task owns its capture. The cohort journal is the durable sequence across tasks.
    const ledger=new CounterfactualDecisionLedger({clock:()=>clock,deliveryEnabled:false});
    const d=ledger.capture(input(m.window));
    fs.writeFileSync('decisions/'+d.id+'.json',JSON.stringify(d),{flag:'wx'});
    const ref=m.window.candidates.find(c=>c.name===d.chosenModel);
    const lease=ref?operations.begin(idOf(d,ref),bound(m.window,ref)):null;
    assert.equal(!ref,d.chosenModel===SKIP_REVIEW);
    pending={d,ledger,ref,lease,reasoningMs:performance.now()-t};
    return ref?{decision:d,lease}:{decision:d,lease:null,...finish(null,0)};
  }
  if(m.stage==='grant'){
    assert.ok(pending?.lease && m.receipt===pending.d.id);
    return finish(m.manifest,m.waitingMs);
  }
  if(m.stage==='close'){
    assert.ok(!pending);
    const cpu=process.cpuUsage();return {count,anchor,paid:paid.length,cpuMs:(cpu.user+cpu.system)/1000};
  }
  throw Error('unknown IPC stage');
}
process.on('message',m=>{try{process.send(handle(m));}catch(e){process.send({error:String(e.stack??e)});}});
