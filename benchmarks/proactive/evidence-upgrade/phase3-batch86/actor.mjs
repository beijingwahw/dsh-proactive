import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {CounterfactualDecisionLedger} from '../../../../src/runtime/counterfactual-decision-ledger.ts';
import {OperationLedger, operationBinding, operationId} from '../../../../src/runtime/operation-ledger.ts';
import {declarationStatus, planTriage} from '../../../../src/runtime/release-triage.ts';

const sha = data=>createHash('sha256').update(data).digest('hex');
const history=[];
let settings, pending, clock=0, decisions, operations, anchor=null;
const area=name=>'journal/'+name+'.json';
const read=p=>JSON.parse(fs.readFileSync(p));
const fields=(ref)=>[ref.name,ref.version];
function receiptInput(w) {
  const plan=planTriage(w,history,settings.arm), names=w.candidates.map(c=>c.name);
  return {nodeId:settings.provider+'@'+w.version,taskType:'release-triage',chosenModel:plan.chosen,candidates:names,
    policyVersion:'release-triage.v1/'+settings.arm,predictions:plan.predictions,
    behaviorProbabilities:Object.fromEntries(names.map(n=>[n,Number(n===plan.chosen)])),
    context:{tenant:settings.tenant,provider:settings.provider,window:w.index,version:w.version,evaluation:w.evaluation,
      candidates:w.candidates,scores:plan.scores,globalOrigins:plan.globalOrigins,localOrigins:plan.localOrigins},
    budget:{tokens:0,cost:1,wallClockMs:60000}};
}
function binding(d,ref) {
  return operationBinding('read-release-manifest',{provider:settings.provider,upstream:d.context.version,consumer:ref});
}
function identity(d,ref) {
  return {tenantId:settings.tenant,instanceId:d.nodeId,occurrence:'read/'+ref.name+'@'+ref.version};
}
function verify(d, ref, lease, encoded) {
  const bytes=Buffer.from(encoded,'base64');
  assert.ok(bytes.length>0 && bytes.length<=65536);
  assert.equal(sha(bytes),ref.digest);
  const manifest=JSON.parse(bytes);
  assert.deepEqual([manifest.name,manifest.version],fields(ref));
  const range=manifest.dependencies?.[settings.provider] ?? null;
  const status=declarationStatus(range,d.context.version);
  const goal={schema:'release-triage-verdict.v1',tenant:settings.tenant,provider:settings.provider,upstream:d.context.version,
    ref,sourceDecision:d.id,operation:lease.operationId,attempt:lease.attemptId,status,range};
  return {goal, observation:{receipt:d.id,consumer:ref.name,version:ref.version,range:settings.arm==='erased'?null:range,
    offered:d.candidates,evaluation:d.context.evaluation}};
}
function restore(expected) {
  const files=fs.readdirSync('journal').sort();
  assert.equal(files.length,expected);
  const records=[], seen=new Set();
  for(const [i,file] of files.entries()){
    assert.equal(file,String(i).padStart(5,'0')+'.json');
    const raw=fs.readFileSync('journal/'+file), row=JSON.parse(raw), d=row.decision;
    assert.equal(row.previous,anchor);
    assert.equal(d.at,row.window.at);
    const {id,at,...captured}=d;
    assert.deepEqual(captured,receiptInput(row.window));
    assert.ok(!seen.has(id)); seen.add(id);
    const ref=row.window.candidates.find(c=>c.name===d.chosenModel);
    const {goal,observation}=verify(d,ref,row.lease,row.manifest);
    const goalBytes=fs.readFileSync('goals/'+id+'.json');
    assert.equal(sha(goalBytes),row.goalDigest);
    assert.deepEqual(JSON.parse(goalBytes),goal);
    assert.equal(row.lease.operationId,operationId(identity(d,ref)));
    assert.equal(row.operation.binding,binding(d,ref));
    assert.equal(row.operation.id,row.lease.operationId);
    assert.equal(row.operation.state,'tool-completed');
    assert.equal(row.operation.attempts[0].id,row.lease.attemptId);
    assert.equal(row.operation.attempts[0].evidence,ref.digest);
    records.push(row.operation); history.push(observation); anchor=sha(raw);
  }
  operations.restore({version:1,records});
  const restored=decisions.snapshot();
  assert.equal(restored.pending.length,0);
  assert.deepEqual(restored.consumed.map(x=>x).sort(),[...seen].sort());
}
function handle(m) {
  if(m.stage==='open'){
    assert.ok(!settings);settings=m;
    operations=new OperationLedger({now:()=>clock});
    decisions=new CounterfactualDecisionLedger({clock:()=>clock,persistPath:'decisions.json',deliveryEnabled:false});
    restore(m.completed);
    return {completed:history.length,anchor};
  }
  if(m.stage==='choose'){
    assert.ok(!pending);
    clock=m.window.at;
    const t=performance.now(), d=decisions.capture(receiptInput(m.window));
    const ref=m.window.candidates.find(c=>c.name===d.chosenModel);
    const lease=operations.begin(identity(d,ref),binding(d,ref));
    pending={window:m.window,decision:d,ref,lease,reasoningMs:performance.now()-t};
    return {decision:d,lease};
  }
  if(m.stage==='grant'){
    assert.ok(pending && m.receipt===pending.decision.id);
    const t=performance.now(), {window,decision,ref,lease,reasoningMs}=pending;
    const {goal,observation}=verify(decision,ref,lease,m.manifest);
    const operation=operations.finish(lease.operationId,lease.attemptId,'tool-completed',ref.digest,decision.id);
    const path='goals/'+decision.id+'.json';
    fs.writeFileSync(path,JSON.stringify(goal),{flag:'wx'});
    const goalBytes=fs.readFileSync(path);
    assert.deepEqual(JSON.parse(goalBytes),goal);
    const goalDigest=sha(goalBytes), success=goal.status==='excluded';
    const costs={tokens:0,money:null,reasoningMs,actionMs:performance.now()-t,waitingMs:m.waitingMs};
    decisions.settle(decision.taskType,{nodeId:decision.nodeId,modelId:ref.name,quality:Number(success),success,
      evidenceKind:'tool-completed',costs},decision.id);
    const row={previous:anchor,window,decision,lease,operation,manifest:m.manifest,goalDigest,costs};
    const target=area(String(history.length).padStart(5,'0'));
    fs.writeFileSync(target,JSON.stringify(row),{flag:'wx'});
    anchor=sha(fs.readFileSync(target)); history.push(observation); pending=null;
    return {goalDigest,anchor};
  }
  if(m.stage==='close'){
    assert.ok(!pending);
    const cpu=process.cpuUsage();
    return {anchor,completed:history.length,cpuMs:(cpu.user+cpu.system)/1000};
  }
  throw Error('unknown actor request');
}
process.on('message',m=>{
  try {process.send(handle(m));}
  catch(error){process.send({error:String(error.stack??error)});}
});
