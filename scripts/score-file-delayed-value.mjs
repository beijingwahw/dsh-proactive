import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {auditFileFiniteControlState} from '../src/runtime/finite-evidence-audit/file-finite-control-audit.mjs';
import {scoreProcessTree} from '../src/runtime/finite-evidence-audit/process-tree-cost.mjs';

const [location,output]=process.argv.slice(2),root=path.resolve(location),at=(...parts)=>path.join(root,...parts);
const read=f=>JSON.parse(fs.readFileSync(f)),hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const p=read(at('protocol.json')),protocol=hash(at('protocol.json'));
const rotated=p.version==='file-delayed-information-rotation.v1';
assert.ok(rotated||p.version==='file-delayed-information.v1');
for(const [file,digest]of Object.entries(p.files))assert.equal(hash(at(file)),digest,file);
assert.deepEqual(p.limits,{cpuMs:30000,wallMs:60000});assert.equal(p.modelTokens,0);assert.equal(p.config.informationBudget,1);
const replicas=rotated?[0,1,2,3]:[undefined];
if(rotated){
  const parent=read(at('original-protocol.json'));
  assert.equal(hash(at('original-protocol.json')),p.rotation.parentProtocol);
  for(const key of ['config','contexts','entropy','limits','modelTokens'])assert.deepEqual(p[key],parent[key]);
  for(const file of ['actor.mjs','engine.mjs'])assert.equal(p.files[file],parent.files[file]);
  const draws=p.rotation.terminalDraws;assert.equal(draws.length,4);
  assert.ok(draws.every(x=>Number.isSafeInteger(x)&&x>=0&&x<2**48));assert.equal(p.rotation.spacing,2**46);
  assert.deepEqual(draws,replicas.map(i=>(draws[0]+i*2**46)%2**48));
}
const key=(m,bit,h,r)=>JSON.stringify([m,bit,h,r]);
assert.deepEqual(p.cases.map(c=>key(c.m,c.bit,c.horizon,c.rotation)).sort(),
  [0,1].flatMap(m=>[0,1].flatMap(bit=>[1,2].flatMap(h=>replicas.map(r=>key(m,bit,h,r))))).sort());
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,JSON.stringify([x,y]));
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const files=(rev,good)=>Object.fromEntries(['s0','s1'].map((scope,i)=>[scope,Buffer.from(JSON.stringify({
  schema:'config.v1',revision:rev,value:i===good?42:-1,unit:'ms'})).toString('base64')]));
const runs=[];
for(const c of p.cases){
  const state=read(at(c.id,'state.json')),f=state.config.finiteEvidence;
  assert.deepEqual(f,{...p.config.finiteEvidence,horizon:c.horizon});
  const audit=auditFileFiniteControlState(state);assert.equal(audit.pairs,2);
  const request=at(c.id+'.request.json');
  assert.deepEqual(read(request),{version:'process-tree-request.v1',executable:p.executable,cwd:p.registeredRoot,
    args:[path.win32.join(p.registeredRoot,'registered/scripts/run-file-delayed-value.mjs'),'worker',p.registeredRoot,c.id],budget:p.limits,pollMs:10});
  assert.deepEqual(read(at(c.id+'.claim.json')),{protocol,request:hash(request)});
  const report=read(at(c.id+'.report.json')),os=scoreProcessTree(report,fs.readFileSync(request,'utf8'));
  assert.ok(os.success&&os.withinBudget&&report.measurement.totalProcesses>=2);
  const journal=fs.readFileSync(at(c.id+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(journal.length,7);
  const last=read(at(c.id+'.done.json'));
  assert.deepEqual(last,{environmentPid:report.rootPid,...journal[6]});
  assert.notEqual(last.pid,last.environmentPid);assert.equal(last.kind,'complete');assert.ok(last.pathReads>0);assert.equal(last.node,p.node);
  const rows=[];let previous=files(0,1);
  for(let i=0;i<2;i++){
    const [q,g]=state.records.slice(2*i,2*i+2),receipt=q.decision.context.finiteEvidence;
    const signal=i?1-c.bit:c.bit,target=i?c.m:c.m===0?signal:1-signal;
    const queryFiles=files(2*i+1,signal),goalFiles=files(2*i+2,target);
    assert.deepEqual(q.baseline,previous);assert.deepEqual(q.observation.files,queryFiles);assert.deepEqual(g.baseline,queryFiles);
    assert.deepEqual(g.observation.files,goalFiles);previous=goalFiles;
    assert.deepEqual(journal[3*i],{kind:'query-frozen',task:q.task.id,decision:q.information.decision});
    assert.deepEqual(journal[3*i+1],{kind:'action-frozen',task:g.task.id,prior:g.priorDecision,decision:g.decision});
    assert.deepEqual(journal[3*i+2],{kind:'settled',task:g.task.id,operation:g.operationId});
    assert.equal(g.priorDecision.context.actionRandomization.numerator,p.entropy[g.task.id].prior);
    assert.equal(g.decision.context.actionRandomization.numerator,rotated&&i===1?p.rotation.terminalDraws[c.rotation]:p.entropy[g.task.id].action);
    assert.equal(fs.readFileSync(at(c.id,'artifacts',g.operationId+'.json'),'utf8'),g.observation.artifact);
    const obs=q.information.observation,paid=Boolean(obs);
    if(obs)assert.deepEqual(read(at(c.id,'artifacts',q.information.operationId+'.json')),obs);
    const success=g.decision.chosenModel==='s'+target,tariff=2.4+.4*Number(paid)+.5*Number(!success);
    close(tariff,audit.details[i].tariffCost);assert.equal(audit.details[i].goal,success);
    const weights=receipt.plan.weights;
    if(i===0){
      assert.deepEqual(weights,[.5,.5]);
      for(const scope of f.world.scopes)for(const bit of ['true','false'])
        assert.deepEqual(receipt.conditionals[scope][bit].goal,{s0:.5,s1:.5});
      assert.deepEqual(receipt.goalUnconditional.goal,{s0:.5,s1:.5});
      assert.equal(paid,c.horizon===2);
      // Executed 48-bit epsilon law is within 1e-14 of .95/.05.
      close(receipt.plan.choices['inspect:s0'].increment,c.horizon===2?10.5*(.95-.5)-.4:-.4);
    }else{
      const expected=c.horizon===2?[Number(c.m===0),Number(c.m===1)]:[.5,.5];
      assert.deepEqual(weights,expected);assert.equal(paid,false);
      assert.deepEqual(g.decision.predictions,{s0:expected[0],s1:expected[1]});
    }
    rows.push({task:g.task.id,query:q.information.decision.chosenModel,paid,sourceReceipt:q.decision.id,
      targetReceipt:g.decision.id,businessLaw:g.decision.behaviorProbabilities,businessAction:g.decision.chosenModel,
      prediction:g.decision.predictions,weights,success,tariff,tariffNet:10*Number(success)-tariff,
      plannedAcquisitionIncrement:receipt.plan.choices['inspect:s0']?.increment??null});
  }
  for(const s of f.world.scopes)assert.equal(fs.readFileSync(at(c.id,'input',s+'.txt')).toString('base64'),previous[s]);
  runs.push({...c,rows,cpuMs:os.cpuMs,wallMs:os.wallMs,processCost:os.cost,net:sum(rows.map(r=>r.tariffNet))-os.cost});
}
for(const m of [0,1])for(const bit of [0,1])for(const rotation of replicas){
  const pair=runs.filter(r=>r.m===m&&r.bit===bit&&r.rotation===rotation).sort((a,b)=>a.horizon-b.horizon);
  for(const key of ['businessLaw','businessAction','prediction','success'])assert.deepEqual(pair[0].rows[0][key],pair[1].rows[0][key]);
}
const summary=[1,2].map(horizon=>{
  const group=runs.filter(r=>r.horizon===horizon);
  return {horizon,firstGoals:sum(group.map(r=>+r.rows[0].success)),secondGoals:sum(group.map(r=>+r.rows[1].success)),
    paidQueries:sum(group.flatMap(r=>r.rows.map(s=>+s.paid))),tariffNet:sum(group.flatMap(r=>r.rows.map(s=>s.tariffNet))),
    processCost:sum(group.map(r=>r.processCost)),net:sum(group.map(r=>r.net))};
});
const result={protocol,scope:'predeclared two-step synthetic mechanism, two laws crossed with two first signals',...(rotated?{rotation:p.rotation}:{}),
  summary,runs,netDifference:summary[1].net-summary[0].net,populationConfidence:null,policyPromoted:false};
if(output)fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(summary));
