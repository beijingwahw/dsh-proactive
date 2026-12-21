import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagePath = path.join(repoRoot, 'benchmarks/proactive/natural-shadow-main-study-amendment.json');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileSha256 = (relativePath) => sha256(fs.readFileSync(path.join(repoRoot, relativePath)));
let passed = 0;
const checks = [];
function check(name, condition) {
  assert.ok(condition, name);
  passed += 1;
  checks.push(name);
}

function validatePackage(value) {
  assert.equal(value.schemaVersion, '1.0.0-natural-shadow-main-study-amendment-package');
  assert.equal(value.packageId, 'natural-shadow-main-study-2026-12-02');
  assert.equal(value.status, 'NOT_AUTHORIZED_NOT_READY');
  assert.equal(value.objective, '世界上最好的主动智能');
  assert.equal(value.sourcePilot.syntheticOnly, true);
  assert.equal(value.sourcePilot.naturalPilotPerformed, false);
  assert.equal(value.sourcePilot.confirmatoryPowerMayUseSyntheticVariance, false);
  assert.equal(fileSha256(value.sourcePilot.manifestPath), value.sourcePilot.manifestSha256);
  assert.equal(fileSha256(value.sourcePilot.reportPath), value.sourcePilot.reportSha256);
  const report = JSON.parse(gunzipSync(fs.readFileSync(path.join(repoRoot, value.sourcePilot.reportPath))).toString('utf8'));
  const deltas = report.siteResults.map((site) => site.pairedBrierDelta);
  assert.equal(deltas.length, 4);
  const mean = deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length;
  const variance = deltas.reduce((sum, delta) => sum + (delta - mean) ** 2, 0) / (deltas.length - 1);
  assert.ok(Math.abs(variance - value.powerPlanning.siteDifferenceVariance) <= 1e-15);
  const planning = value.powerPlanning;
  assert.equal(planning.varianceSource, 'SYNTHETIC_PILOT_PLANNING_ONLY');
  assert.equal(planning.minimumDetectableBrierDifference, 0.01);
  assert.equal(planning.twoSidedAlpha, 0.05);
  assert.equal(planning.power, 0.8);
  assert.equal(planning.designEffect, 1);
  assert.equal(planning.attritionAllowance, 0.1);
  assert.equal(planning.zOneMinusAlphaOverTwo, 1.959963984540054);
  assert.equal(planning.zPower, 0.8416212335729143);
  const calculated = Math.ceil(((planning.zOneMinusAlphaOverTwo + planning.zPower) ** 2 * planning.siteDifferenceVariance * planning.designEffect) / (planning.minimumDetectableBrierDifference ** 2) / (1 - planning.attritionAllowance));
  assert.equal(calculated, planning.calculatedSites);
  assert.equal(Math.max(4, calculated), planning.requiredMainSites);
  assert.equal(planning.naturalPilotRequiredForConfirmatoryPower, true);
  assert.equal(planning.naturalPilotStatus, 'NOT_PERFORMED');
  assert.equal(value.design.minimumWorkflowClasses, 4);
  assert.equal(value.design.minimumCalendarPeriods, 2);
  assert.equal(value.design.minimumDurationDaysPerSite, 14);
  assert.equal(value.design.minimumCheckpointsPerSite, 288);
  assert.equal(value.design.checkpointIntervalMs, 300000);
  assert.equal(value.design.forecastHorizonMs, 120000);
  assert.equal(value.design.topK, 3);
  assert.equal(value.design.candidateTuningOnMainDataAllowed, false);
  assert.equal(value.design.adaptiveEfficacyStopAllowed, false);
  assert.equal(value.endpoints.primary.id, 'siteMeanBrierDifference');
  assert.match(value.endpoints.primary.definition, /negative favors the candidate/);
  assert.match(value.endpoints.interruption, /not estimable/);
  assert.equal(value.analysis.siteWeighting, 'Equal weight per independent site');
  assert.equal(value.analysis.missingOutcomeImputation, 'Prohibited; report explicit bounds and missing counts');
  assert.equal(value.analysis.worldBestInference, false);
  assert.equal(value.authorizationGates.naturalPilot.includes('natural four-site pilot'), true);
  assert.equal(value.readiness.readyForMainExecution, false);
  assert.ok(value.readiness.missing.length >= 7);
  for (const required of [
    'No main collection is authorized by this package.',
    'Synthetic pilot variance cannot be used as confirmatory natural-power evidence.',
    'No candidate tuning, endpoint change, or allocation change is permitted after main outcomes are visible.',
    'No missing outcome may be imputed as success.',
    'No withdrawal may be relabeled as completion.',
    'No failed or interrupted run may be deleted or relabeled as PASS.',
    'No world-best, natural-deployment, human-trust, or independent-superiority claim is permitted from this package.',
  ]) assert.ok(value.prohibitions.includes(required));
  return { report, variance, calculated };
}

const packageValue = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const { report, variance, calculated } = validatePackage(packageValue);
check('main amendment identity and unauthorized status are exact', true);
check('source synthetic pilot manifest and report hashes match', true);
check('site-level variance is independently recomputed from the pilot report', true);
check('power calculation reproduces the required main site count', calculated === packageValue.powerPlanning.requiredMainSites);
check('synthetic variance is explicitly barred from confirmatory power', true);
check('natural pilot is still required before main power is frozen', true);
check('design, endpoints, allocation, analysis, and stop rules are explicit', true);
check('main execution readiness is false', true);

function rejectTamper(mutator) {
  const tampered = structuredClone(packageValue);
  mutator(tampered);
  assert.throws(() => validatePackage(tampered));
  passed += 1;
  checks.push('adversarial main-amendment tamper rejected');
}
rejectTamper((value) => { value.status = 'AUTHORIZED'; });
rejectTamper((value) => { value.sourcePilot.confirmatoryPowerMayUseSyntheticVariance = true; });
rejectTamper((value) => { value.powerPlanning.siteDifferenceVariance = 0.001; });
rejectTamper((value) => { value.powerPlanning.requiredMainSites = 400; });
rejectTamper((value) => { value.readiness.readyForMainExecution = true; });
rejectTamper((value) => { value.design.candidateTuningOnMainDataAllowed = true; });

console.log(JSON.stringify({
  status: 'PASS',
  checks: passed,
  checkNames: checks,
  siteDifferenceVariance: variance,
  calculatedSites: calculated,
  requiredMainSites: packageValue.powerPlanning.requiredMainSites,
  readyForMainExecution: false,
  naturalPilotPerformed: false,
  evidenceClass: 'SCRIPTED_MAIN_AMENDMENT_READINESS_NOT_NATURAL_OR_WORLD_BEST_EVIDENCE',
}, null, 2));
