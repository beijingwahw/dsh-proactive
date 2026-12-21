import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {FileCollectionBudget} from '../dist/index.mjs';
import {auditGenerationConstructionFailure} from './lib/generation-construction-audit.mjs';
const [root,proofFile,output]=process.argv.slice(2);assert.ok(root&&proofFile&&output&&!fs.existsSync(output));
const verified=await auditGenerationConstructionFailure(root);assert.deepEqual(verified,JSON.parse(fs.readFileSync(proofFile)));
const budget=FileCollectionBudget.open(verified.proof.budgetRoot),before=budget.snapshot(),beforeLiability=budget.liability();
const attempt=before.attempts.find(a=>a.id===verified.proof.attemptId);assert.ok(attempt?.process&&attempt.process.success===false);
const a=budget.settleUnexecuted(attempt.id,verified.evidence),after=budget.snapshot(),afterLiability=budget.liability();
assert.deepEqual(a.process,attempt.process);assert.equal(a.business.tariff,0);assert.equal(afterLiability.cpuMs,beforeLiability.cpuMs);assert.equal(afterLiability.wallMs,beforeLiability.wallMs);
assert.throws(()=>budget.claimLaunch(attempt.id));assert.deepEqual(FileCollectionBudget.open(verified.proof.budgetRoot).snapshot(),after);
const report={version:'file-generation-nonexecution-reconciliation.v1',before,beforeLiability,after,afterLiability,
 proofFile:path.resolve(proofFile),evidence:verified.evidence,originalFailedProcessPreserved:true,originalAttemptReplayPermitted:false,policyImprovementEstablished:false};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({closed:a.state,beforeLiability,afterLiability,originalFailedProcessPreserved:true,originalAttemptReplayPermitted:false}));
