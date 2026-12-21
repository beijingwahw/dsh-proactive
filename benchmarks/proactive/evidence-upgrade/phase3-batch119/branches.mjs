// Internal numerical differential test. Deliberately provide no accepted
// values, file bodies, provisional draws or verifier-only validity flags.
import {viabilityProof} from '../../../../src/runtime/file-reference-viability.ts';
import {FILE_TASK_DISCOUNTS} from '../../../../src/runtime/file-task-discounts.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const cases=JSON.parse(readFileSync(0,'utf8'));
const scopes=['left','right'];
let comparisons=0;
for(const c of cases){
  const current={version:'tracking-task-evidence.v1',halfLifeTasks:8,arms:{left:c.arms[0],right:c.arms[1]}};
  const record=([left,right])=>({verdict:{changed:{left,right}}});
  const history=c.history.map(record);
  const origin=history.length-1;
  for(const t of c.past){
    const row=record(t.bits);
    row.verdict.goalAchieved=t.hit;
    row.priorDecision={context:{conditionalEvidence:current}};
    row.decision={chosenModel:scopes[t.choice],context:{actionRandomization:{numerator:t.u}}};
    history.push(row);
  }
  const before=JSON.stringify([current,history]);
  const result=viabilityProof(scopes,history,origin,c.h,current,FILE_TASK_DISCOUNTS[7]);
  assert.deepEqual(result,c.expected,JSON.stringify(c));
  assert.equal(JSON.stringify([current,history]),before);
  comparisons++;
}
console.log(JSON.stringify({comparisons}));
