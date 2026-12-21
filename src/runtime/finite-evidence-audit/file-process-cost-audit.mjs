// Independent declared-cost contract checks. No production profile parser.
import assert from 'node:assert/strict';
export function auditFileProcessCostProfile(profile, config) {
 const p=profile,keys=(x,expected)=>assert.deepEqual(Object.keys(x).sort(),expected.sort());
 keys(p,['version','id','revision','tenantId','fittedAt','validUntil','source','scope','rates','contexts']);
 assert.equal(p.version,'file-finite-process-cost.v1');assert.equal(p.tenantId,config.tenantId);
 assert.match(p.id,/^[a-zA-Z0-9._/-]{1,128}$/);assert.ok(Number.isSafeInteger(p.revision)&&p.revision>0);
 assert.ok(Number.isSafeInteger(p.fittedAt)&&p.fittedAt>=0&&Number.isSafeInteger(p.validUntil)&&p.validUntil>p.fittedAt);
 keys(p.source,['kind','evidenceIds']);assert.equal(p.source.kind,'host-estimate');assert.ok(p.source.evidenceIds.length>0&&p.source.evidenceIds.length<=64);
 assert.equal(new Set(p.source.evidenceIds).size,p.source.evidenceIds.length);for(const id of p.source.evidenceIds)assert.match(id,/^[a-zA-Z0-9._/-]{1,128}$/);
 assert.equal(p.scope,'pair-processing-excluding-domain-tariff');assert.deepEqual(p.rates,{cpuMs:.001,wallMs:.0001});
 assert.ok(Object.keys(p.contexts).length>0&&Object.keys(p.contexts).length<=8);
 for(const [context,row]of Object.entries(p.contexts)){
  assert.match(context,/^[a-zA-Z0-9._/-]{1,128}$/);keys(row,['none',...config.scopes.map(s=>'inspect:'+s)]);
  for(const cost of Object.values(row)){keys(cost,['cpuMs','wallMs']);assert.ok([cost.cpuMs,cost.wallMs].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1e9));}
 }
 for(const pair of config.finiteEvidence.pairs){assert.ok(p.fittedAt<=pair.query.windowStart&&pair.goal.deadlineAt<=p.validUntil);assert.ok(Object.hasOwn(p.contexts,pair.query.evidencePlan.context));}
 return contexts=>contexts.map(context=>Object.fromEntries(Object.entries(p.contexts[context]).map(([key,value])=>[key,.001*value.cpuMs+.0001*value.wallMs])));
}
