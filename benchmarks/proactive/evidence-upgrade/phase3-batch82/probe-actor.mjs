import {startDeclaredReview} from '../../../../scripts/lib/declared-release-worker.mjs';
import {WorldReadPolicy} from '../../../../src/runtime/world-read-policy.ts';

// A forced choice is its own behavior policy. Preserve the original model
// recommendation and the pre-action prediction in the intervention receipt.
startDeclaredReview({policyVersion:'world-read-probe.v1',worldPolicyForArm(arm){
  const match=/^probe-(\d+)-(read|wait)$/.exec(arm);
  if (!match) throw Error('invalid release intervention');
  const index=Number(match[1]), choice=match[2];
  const policy=new WorldReadPolicy('world');
  return {
    observe:row=>policy.observe(row),
    get modelUpdates(){return policy.modelUpdates;},
    forecast(decision){
      const p=policy.forecast(decision);
      return decision.index===index ? {...p,intervention:{choice,modelWantedRead:p.wantRead},wantRead:choice==='read'} : p;
    },
  };
}});
