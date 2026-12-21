import fs from 'node:fs';import assert from 'node:assert/strict';import {auditGenerationConstructionFailure} from './lib/generation-construction-audit.mjs';
const [root,output]=process.argv.slice(2);assert.ok(root&&output&&!fs.existsSync(output));
const result=await auditGenerationConstructionFailure(root);fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({attempt:result.proof.attemptId,semantics:result.proof.semantics,processCostRetained:result.proof.processCostRetained,evidenceDigest:result.evidence.evidenceDigest,settled:false}));
