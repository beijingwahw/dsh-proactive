import assert from 'node:assert/strict';
import {goalPolicyFingerprint,validateGoalEvidence} from '../../../../src/policy/goal-evidence.ts';
import {createBaselinePolicy} from '../../../../src/policy/policy-types.ts';

const baseline=createBaselinePolicy(),candidate={...baseline,id:'candidate'};
const metric={id:'arithmetic-control.v1',unit:'ticks',negativeValue:'measured net cost',aggregation:'sum-per-fixed-suite'};
const fixture={phase:'promotion',status:'accepted',evidenceId:'control',metric,scope:'fixed-task-suite',
  candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),
  evidenceDigest:'0'.repeat(64),reason:'exact arithmetic control',window:{start:1,end:2},decisionIds:['c','b'],budgetVerified:true};
let cases=0,falseAdmissions=0,falseRejections=0,valid=0;
for(const exponent of [0,12,24,30,40,48]){
  const denominator=2**exponent;
  for(const base of [-10,0,10]){
    for(const gain of [-2,-1,0,1,2,3,4]){
      for(const minimum of [0,1,2]){
        for(const offset of [-2,-1,0,1,2]){
          const consistent=BigInt(Math.abs(offset))*100000000n<=BigInt(denominator);
          const approve=consistent && gain>minimum && gain+offset>minimum;
          const comparison={baseline:base/denominator,candidate:(base+gain)/denominator,
            difference:(gain+offset)/denominator,minimum:minimum/denominator};
          let accepted=true;
          try{validateGoalEvidence({...fixture,comparison},candidate,baseline,metric);}
          catch(error){assert.match(error.message,/invalid independent goal evidence/);accepted=false;}
          cases++;valid+=Number(approve);
          falseAdmissions+=Number(accepted&&!approve);falseRejections+=Number(approve&&!accepted);
        }
      }
    }
  }
}
console.log(JSON.stringify({classification:'synthetic arithmetic only',cases,valid,falseAdmissions,falseRejections}));
assert.equal(falseAdmissions,0);assert.equal(falseRejections,0);
