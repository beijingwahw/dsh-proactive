import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {scoreReconciledCollection} from './score-file-reconciled-collection.mjs';
const [root,out]=process.argv.slice(2);assert.ok(root&&out&&!fs.existsSync(out));const read=f=>JSON.parse(fs.readFileSync(f)),score=scoreReconciledCollection(root),p=read(path.join(root,'plan.json')),bf=path.join(p.collection.budgetRoot,'budget.json'),b=read(bf),a=b.attempts[0],cf=path.join(p.series.root,'costs.json'),rejections=[];
function corrupt(name,file,mutate){const x=read(file);mutate(x);const fake=Buffer.from(JSON.stringify(x));assert.throws(()=>scoreReconciledCollection(root,{bytes:f=>path.resolve(f)===path.resolve(file)?fake:fs.readFileSync(f)}));rejections.push(name);}
corrupt('failed process falsely eligible for promotion',cf,x=>x.entries[0].receipt.verdict.status='accepted');
corrupt('zero actual CPU after failure',bf,x=>x.attempts[0].process.cpuMs=0);
corrupt('zero tools despite completed effects',bf,x=>x.attempts[0].business.tariff=0);
corrupt('deleted reconciliation disposition',bf,x=>delete x.attempts[0].reconciliation);
corrupt('different reconciled suite',bf,x=>x.attempts[0].reconciliation.suiteId='foreign');
corrupt('rewritten effect evidence binding',bf,x=>x.attempts[0].reconciliation.evidenceDigest='0'.repeat(64));
corrupt('invented collector success',bf,x=>x.attempts[0].process.success=true);
corrupt('unearned policy comparison',cf,x=>x.entries[0].receipt.verdict.comparison.candidate+=10);
corrupt('missing child from final completion',path.join(root,'costs','coordinator','completion.json'),x=>delete x.outputs.stages[p.costStages[0].id]);
const first=score.operations[0],source=Object.values(p.programs)[0].source.root;
corrupt('changed physical effect artifact',path.join(source,'artifacts',first.id+'.json'),x=>x.decisionId='foreign');
fs.writeFileSync(out,JSON.stringify({score,rejectedSemanticForgeries:rejections,passed:true},null,2),{flag:'wx'});console.log(JSON.stringify({rejected:rejections.length,operations:score.operations.length,passed:true}));
