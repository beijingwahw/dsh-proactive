import { startDeclaredReview } from '../../../../scripts/lib/declared-release-worker.mjs';
import { WorldReadPolicy, isWorldReadArm } from '../../../../src/runtime/world-read-policy.ts';

startDeclaredReview({ policyVersion: 'world-read.v1',
  worldPolicyForArm: arm => isWorldReadArm(arm) ? new WorldReadPolicy(arm) : undefined });
