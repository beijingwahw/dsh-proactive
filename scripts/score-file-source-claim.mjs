// Independent fixed mechanism scorer. No runtime, learner or verifier imports.
import fs from 'node:fs';import crypto from 'node:crypto';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
export function scoreFileSourceClaim(bundle){
  assert.equal(bundle.version,'file-source-claim-mechanism.v1');assert.equal(bundle.tasks,14);
  const s=bundle.snapshot,c=s.sourceClaims;assert.equal(s.config.sourceClaim,'serial-source-forecast.v1');assert.equal(s.config.information,'none');
  assert.equal(s.records.length,14);assert.equal(bundle.beforeActions.length,14);assert.equal(c.entries.length,14);
  assert.deepEqual(c.config,{familyId:hash(JSON.stringify([s.config.tenantId,s.skill.digest,'serial-source-forecast.v1'])),alpha:.05,bet:.5,maxEvents:128});
  let product=1,maximum=1,rejectedAt=null,goals=0;const ids=new Set(),rows=[];
  for(const [i,r]of s.records.entries()){
    const d=r.decision,entry=c.entries[i],t=r.task,chosen=d.chosenModel,o=r.observation;
    assert.equal(t.id,`claim-${i}`);assert.equal(t.phase,'eval');assert.equal(t.windowEnd-t.windowStart,1000);assert.equal(t.deadlineAt-t.windowStart,2000);
    assert.deepEqual(d,bundle.beforeActions[i]);assert.ok(!ids.has(d.id));ids.add(d.id);assert.ok(d.at>=t.windowEnd&&d.at<=t.deadlineAt&&o.at>=d.at);
    assert.equal(r.closure,undefined);assert.equal(r.resultQueries,undefined);assert.equal(r.originalResult,undefined);assert.equal(r.information.attempts,0);
    const expected=Object.fromEntries(s.config.scopes.map(k=>[k,Buffer.from(JSON.stringify({schema:'config.v1',revision:i+1,value:i%3===0?42:-1,unit:'ms'})).toString('base64')]));
    assert.deepEqual(o.files,expected);if(i)assert.deepEqual(r.baseline,s.records[i-1].observation.files);
    const bytes=Buffer.from(o.files[chosen],'base64'),a=JSON.parse(o.artifact),v=JSON.parse(bytes),op=s.operations.records.find(op=>op.id===r.operationId);
    assert.equal(op.attempts.length,1);assert.deepEqual(op.identity,{tenantId:s.config.tenantId,instanceId:t.id,occurrence:'verify-valid-config-v1'});
    assert.equal(a.version,'valid-config-change.v1');assert.equal(a.taskId,t.id);assert.equal(a.decisionId,d.id);assert.equal(a.operationId,r.operationId);assert.equal(a.scope,chosen);assert.equal(a.digest,hash(bytes));
    const goal=o.at<=t.deadlineAt&&o.files[chosen]!==r.baseline[chosen]&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;
    assert.equal(goal,i%3===0);assert.equal(r.verdict.goalAchieved,goal);if(goal)goals++;
    const claim=d.context.sourceClaim,p=d.context.hypotheses.actionForecasts.source[chosen];assert.ok(Number.isFinite(p)&&p>=0&&p<=1);
    assert.equal(p,r.priorDecision.context.hypotheses.source.predictions[chosen]);assert.deepEqual(claim,{version:'serial-source-forecast.v1',familyId:c.config.familyId,alpha:.05,bet:.5,forecast:p});
    assert.deepEqual(entry,{receipt:{decisionId:d.id,operationId:r.operationId,policyVersion:d.policyVersion,forecast:p,at:d.at,deadlineAt:t.deadlineAt},result:{decisionId:d.id,outcome:goal,at:o.at,evidenceId:`${d.id}/goal-observation/${o.at}`}});
    product*=1+.5*(p-Number(goal));maximum=Math.max(maximum,product);if(rejectedAt===null&&product>=20)rejectedAt=i+1;
    rows.push({task:t.id,forecast:p,goal,eValue:product});
  }
  assert.ok(Math.abs(c.summary.eValue-product)<1e-10);assert.ok(Math.abs(c.summary.logEValue-Math.log(product))<1e-10);assert.ok(Math.abs(c.summary.maxLogEValue-Math.log(maximum))<1e-10);
  const {eValue,logEValue,maxLogEValue,...metadata}=c.summary;
  assert.deepEqual(metadata,{familyId:c.config.familyId,alpha:.05,bet:.5,scope:'conditional-source-forecast-claim',status:rejectedAt===null?'not-rejected':'rejected',eValueRepresentation:'finite',resolved:14,excluded:0,pending:0,missing:0,rejectedAt,sourceClaimSupported:rejectedAt===null?null:false,policyAdvantageIdentifiable:false,lifetimeScope:'one-persisted-family'});
  return {suite:'file-source-claim-mechanism.v1',classification:'synthetic-mechanism-only',tasks:14,goals,eValue:product,rejectedAt,policyAdvantageIdentifiable:false,rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const result=scoreFileSourceClaim(JSON.parse(fs.readFileSync(process.argv[2])));if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}
