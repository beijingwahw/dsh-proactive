import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {scoreBudgetedSeries} from './score-file-budgeted-series.mjs';
import {scoreProcessTree} from './lib/process-tree-cost.mjs';
import {digest} from './lib/finite-continuing-fixture.mjs';
const [root,faultRoot,out]=process.argv.slice(2);assert.ok(root&&faultRoot&&out&&!fs.existsSync(out));
const read=f=>JSON.parse(fs.readFileSync(f)),score=scoreBudgetedSeries(root),p=read(path.join(root,'plan.json')),budgetFile=path.join(p.collection.budgetRoot,'budget.json'),budget=read(budgetFile),attempt=budget.attempts[0],costFile=path.join(p.series.root,'costs.json');
const rejections=[];function corrupt(name,file,fn){const v=read(file);fn(v);const changed=Buffer.from(JSON.stringify(v));assert.throws(()=>scoreBudgetedSeries(root,{bytes:f=>path.resolve(f)===path.resolve(file)?changed:fs.readFileSync(f)}));rejections.push(name);}
corrupt('deleted failed or completed attempt',budgetFile,x=>x.attempts=[]);
corrupt('zero process cost despite original raw counters',budgetFile,x=>x.attempts[0].process.cpuMs=0);
corrupt('zero verified tool tariff',budgetFile,x=>x.attempts[0].business.tariff=0);
corrupt('fabricated earlier authorization',budgetFile,x=>x.attempts[0].at=x.attempts[0].process.report.hostStartedAt+1);
corrupt('changed original output root',budgetFile,x=>x.attempts[0].outputRoot+='-other');
corrupt('expanded budget after observing outcomes',budgetFile,x=>x.limits.credits+=100);
corrupt('invented goal advantage',costFile,x=>x.entries[0].receipt.verdict.comparison.candidate+=10);
corrupt('changed original process request',attempt.requestPath,x=>x.args.push('another-argument'));
corrupt('confirmed collection silently returned to unknown',budgetFile,x=>x.attempts[0].state='unknown');
corrupt('reduced actual action count',budgetFile,x=>x.attempts[0].business.actions=0);
corrupt('original forecast replaced with post-outcome claim',path.join(p.series.releaseRoot,'run-'+digest(p.runs.find(r=>r.role==='candidate').id),'state.json'),x=>x.records[1].decision.predictions.s0=.333);
const fault=read(path.join(faultRoot,'results.json')),faults=[];
for(const row of fault.results){const s=read(path.join(row.root,'budget.json'));assert.equal(s.attempts.length,1);const a=s.attempts[0],c=scoreProcessTree(read(a.reportPath),fs.readFileSync(a.requestPath,'utf8'));assert.deepEqual(c,row.measured);assert.equal(a.business,null);assert.equal(row.businessVerified,false);assert.equal(row.retryBlocked,true);
 if(c.identifiable){assert.equal(a.state,'observed');assert.equal(a.process.success,false);assert.equal(a.process.cpuMs,c.cpuMs);assert.equal(a.process.wallMs,c.wallMs);assert.equal(row.liability.credits,c.cost+a.toolBudget.tariff);}
 else{assert.equal(a.state,'unknown');assert.equal(a.process,null);assert.equal(row.liability.cpuMs,a.request.budget.cpuMs);assert.equal(row.liability.wallMs,a.request.budget.wallMs);}
 faults.push({name:row.name,identifiable:c.identifiable,processCost:c.identifiable?c.cost:null,businessVerified:false,retainedLiability:row.liability});
}
fs.writeFileSync(out,JSON.stringify({score,rejectedSemanticForgeries:rejections,faults,passed:true},null,2),{flag:'wx'});console.log(JSON.stringify({rejected:rejections.length,nativeFaults:3,passed:true}));
