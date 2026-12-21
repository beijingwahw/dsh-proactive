import assert from 'node:assert/strict';
import { anchorRunEndAtMs, deriveClockBound, isWithinClockBound } from '../dist/index.mjs';

const check = (name, fn) => {
  fn();
  checks.push(name);
};
const checks = [];

check('zero RTT retains frozen scheduler uncertainty', () => {
  const bound = deriveClockBound(0, { timestampResolutionMs: 1, schedulingAllowanceMs: 25 });
  assert.equal(bound.halfRoundTripMs, 0);
  assert.equal(bound.uncertaintyMs, 26);
});
check('measured RTT dominates frozen floor', () => {
  const bound = deriveClockBound(100, { timestampResolutionMs: 1, schedulingAllowanceMs: 25 });
  assert.equal(bound.uncertaintyMs, 50);
});
check('final observer record extends the host end bound', () => {
  const bound = deriveClockBound(0, { timestampResolutionMs: 1, schedulingAllowanceMs: 25 });
  assert.equal(anchorRunEndAtMs(1000, 1023, bound), 1049);
  assert.ok(isWithinClockBound(1023, 0, 1049, bound));
});
check('ordinary in-range timestamps remain accepted', () => {
  const bound = deriveClockBound(4, { timestampResolutionMs: 1, schedulingAllowanceMs: 3 });
  assert.ok(isWithinClockBound(100, 100, 100, bound));
  assert.ok(isWithinClockBound(96, 100, 100, bound));
  assert.ok(isWithinClockBound(104, 100, 100, bound));
  assert.equal(isWithinClockBound(105, 100, 100, bound), false);
});
check('invalid clock inputs fail closed', () => {
  assert.throws(() => deriveClockBound(-1, { timestampResolutionMs: 1, schedulingAllowanceMs: 1 }), /roundTripMs/);
  assert.throws(() => deriveClockBound(1, { timestampResolutionMs: 0, schedulingAllowanceMs: 1 }), /timestampResolutionMs/);
  assert.throws(() => anchorRunEndAtMs(-1, 9, deriveClockBound(0, { timestampResolutionMs: 1, schedulingAllowanceMs: 1 })), /hostEndAtMs/);
});

console.log(JSON.stringify({ status: 'PASS', checks: checks.length, checkNames: checks, evidenceClass: 'CLOCK_BOUNDARY_RUNTIME_REGRESSION' }, null, 2));
