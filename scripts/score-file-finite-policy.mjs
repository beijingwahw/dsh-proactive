// Run: node scripts/score-file-finite-policy.mjs <immutable fixture directory> <report>
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {auditFileFinitePolicyFixture} from './lib/file-finite-policy-audit.mjs';
const root=process.argv[2],report=process.argv[3];if(!root||!report)throw Error('fixture directory and report required');
const rows=['full','frozen','reset','static','bounded-log'].map(name=>{const file=path.join(root,name,'state.json'),bytes=fs.readFileSync(file);return {name,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),...auditFileFinitePolicyFixture(JSON.parse(bytes))};});
const result={version:'file-finite-policy-fixture-score.v1',classification:'deterministic integration/mechanism tests; not a fresh experiment or empirical policy-advantage estimate',rows,limitations:['fixed host time and fixed midpoint entropy','no actual whole-process cost meter','explicit model membership and stable mechanism assumed','shuffled feedback and unseen-task transfer absent']};
fs.writeFileSync(report,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
