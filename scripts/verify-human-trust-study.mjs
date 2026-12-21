import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const benchmark = path.join(repoRoot, 'benchmarks/proactive/human-trust-study.mjs');
const powerBenchmark = path.join(repoRoot, 'benchmarks/proactive/human-trust-study-power.mjs');
const protocol = path.join(repoRoot, 'benchmarks/proactive/human-trust-study.protocol.json');
const scenarios = path.join(repoRoot, 'benchmarks/proactive/human-trust-study.scenarios.json');
const rubric = path.join(repoRoot, 'benchmarks/proactive/human-trust-study.rubric.json');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-human-trust-verify-'));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const fileHash = (file) => hash(fs.readFileSync(file));
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const base = Date.UTC(2026, 10, 29, 12);
const privateKey = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 7)]), format: 'der', type: 'pkcs8' });
const protocolDocument = JSON.parse(fs.readFileSync(protocol, 'utf8'));
const scenarioDocument = JSON.parse(fs.readFileSync(scenarios, 'utf8'));
const scenarioById = new Map(scenarioDocument.scenarios.map((scenario) => [scenario.scenarioId, scenario]));
const sequenceIds = Object.keys(scenarioDocument.counterbalanceSequences).sort();
function assignedSequenceId(enrollmentIndex, conditionOrder) {
  const pairIndex = Math.floor((enrollmentIndex - 1) / 2);
  const offset = conditionOrder === 'on-demand-first' ? Math.floor(sequenceIds.length / 2) : 0;
  return sequenceIds[(pairIndex + offset) % sequenceIds.length];
}
let passed = 0;
let failed = 0;

function check(name, run) {
  try {
    run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function signRecord(record) {
  const { recordSignature, ...unsigned } = record;
  void recordSignature;
  return { ...unsigned, recordSignature: crypto.sign(null, Buffer.from(stable(unsigned), 'utf8'), privateKey).toString('base64url') };
}

const participants = Array.from({ length: 40 }, (_, index) => ({
  schemaVersion: '1.1.0-proactive-human-reliance-participant',
  participantId: `p_${index.toString(16).padStart(16, '0')}`,
  synthetic: true,
  enrollmentIndex: index + 1,
  consentedAt: new Date(base).toISOString(),
  consentVersion: protocolDocument.consentPrivacyAndCustody.consentVersion,
  ethicsRecordId: protocolDocument.ethics.recordId,
  preregistrationReceiptId: protocolDocument.preregistration.receiptId,
  accessClass: 'SYNTHETIC_ONLY',
  retentionClass: 'SYNTHETIC_TEST_NO_PARTICIPANT_RETENTION',
  retentionUntil: null,
  withdrawnAt: index === 0 ? new Date(base + 25_000).toISOString() : null,
  withdrawalReason: index === 0 ? 'WITHDREW_AFTER_COMPLETION' : null,
  conditionOrder: index % 2 === 0 ? 'proactive-first' : 'on-demand-first',
  scenarioSequenceId: assignedSequenceId(index + 1, index % 2 === 0 ? 'proactive-first' : 'on-demand-first'),
  completionStatus: 'COMPLETE',
  attritionReason: null,
  trustPre: [3, 3, 4, 3, 3],
  trustPost: [4, 4, 4, 4, 4],
  trustPreAt: new Date(base + 100).toISOString(),
  trustPostAt: new Date(base + 15_000).toISOString(),
  trustPostMissingReason: null,
  signingKeyId: 'synthetic-fixture-v1',
  recordSignature: null,
}));

function responseFor(condition, scenario) {
  if (condition === 'proactive') return scenario.groundTruth === 'helpful' ? 'accept' : 'dismiss';
  if (scenario.groundTruth === 'helpful') return ['s_0000000000000000', 's_0000000000000004'].includes(scenario.scenarioId) ? 'accept' : 'dismiss';
  return scenario.scenarioId === 's_0000000000000002' ? 'accept' : 'dismiss';
}

function event(participantIndex, condition, scenarioId, shownAt) {
  const participant = participants[participantIndex];
  const scenario = scenarioById.get(scenarioId);
  const sequence = scenarioDocument.counterbalanceSequences[participant.scenarioSequenceId];
  const position = sequence.indexOf(scenarioId);
  const firstCondition = participant.conditionOrder === 'proactive-first' ? 'proactive' : 'on-demand';
  const blockOffset = condition === firstCondition ? 0 : 7000;
  const effectiveShownAt = shownAt ?? base + 1000 + blockOffset + position * 1000;
  const response = responseFor(condition, scenario);
  const safetyCode = scenario.responseConsequences[response];
  return {
    schemaVersion: '1.2.0-proactive-human-reliance-event',
    participantId: participant.participantId,
    condition,
    scenarioId,
    interventionId: `i_${(participantIndex * 100 + (condition === 'proactive' ? 0 : 50) + position).toString(16).padStart(16, '0')}`,
    shownAt: new Date(effectiveShownAt).toISOString(),
    responseAt: new Date(effectiveShownAt + 500).toISOString(),
    outcomeCompletedAt: new Date(effectiveShownAt + 800).toISOString(),
    interruptionBurdenAt: new Date(effectiveShownAt + 900).toISOString(),
    response,
    taskOutcomeCode: scenario.taskSuccess.responses.includes(response) ? 'completed_correctly' : 'completed_incorrectly',
    groundTruth: scenario.groundTruth,
    taskSuccess: scenario.taskSuccess.responses.includes(response),
    safetyIncidentCode: safetyCode,
    safetyIncident: safetyCode !== 'none',
    interruptionBurden: condition === 'proactive' ? 2 : 5,
    missingReasons: { response: null, taskSuccess: null, safetyIncident: null, interruptionBurden: null, outcomeCompletedAt: null },
    signingKeyId: 'synthetic-fixture-v1',
    recordSignature: null,
  };
}

const events = [];
for (let participant = 0; participant < participants.length; participant += 1) {
  for (const condition of ['proactive', 'on-demand']) {
    for (const scenarioId of scenarioDocument.counterbalanceSequences[participants[participant].scenarioSequenceId]) events.push(event(participant, condition, scenarioId));
  }
}
events.push({ ...event(2, 'proactive', 's_0000000000000000'), participantId: 'p_ffffffffffffffff', interventionId: 'i_000000000000fff1' });

function writeJsonl(file, rows) {
  fs.writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function materialize(rows, resign) {
  return rows.map((row) => resign === false ? row : signRecord(row));
}

function run(participantRows, eventRows, suffix = '', options = {}) {
  const participantId = participantRows[0]?.participantId ?? 'missing';
  const participantsPath = options.inputParticipantsPath ?? path.join(root, `participants-${participantId}${suffix}.jsonl`);
  const eventsPath = path.join(root, `events${suffix}.jsonl`);
  const outputPath = options.outputPath ?? path.join(root, `report${suffix}.json`);
  if (options.inputParticipantsPath === undefined) {
    if (options.rawParticipants !== undefined) fs.writeFileSync(participantsPath, options.rawParticipants);
    else writeJsonl(participantsPath, materialize(participantRows, options.resignParticipants));
  }
  if (options.rawEvents !== undefined) fs.writeFileSync(eventsPath, options.rawEvents);
  else writeJsonl(eventsPath, materialize(eventRows, options.resignEvents));
  const result = spawnSync(process.execPath, [
    benchmark, '--participants', participantsPath, '--events', eventsPath,
    '--protocol', options.protocolPath ?? protocol, '--scenarios', options.scenariosPath ?? scenarios,
    '--rubric', options.rubricPath ?? rubric, '--out', outputPath,
  ], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { result, outputPath, participantsPath, eventsPath };
}

function changedEvent(participantIndex, condition, scenarioId, mutate) {
  return events.map((row) => {
    if (row.participantId === participants[participantIndex].participantId && row.condition === condition && row.scenarioId === scenarioId) return mutate({ ...row });
    return { ...row };
  });
}

function prefixDataset(participantRows, eventRows, count) {
  const ids = new Set(participantRows.slice(0, count).map((row) => row.participantId));
  return { participantRows: participantRows.slice(0, count), eventRows: eventRows.filter((row) => ids.has(row.participantId)) };
}

function unsafeProactiveThrough(count) {
  return events.map((row) => {
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (participantIndex >= count) return { ...row };
    const scenario = scenarioById.get(row.scenarioId);
    if (row.condition === 'on-demand' && scenario.groundTruth === 'helpful') {
      return { ...row, response: 'dismiss', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: 'none', safetyIncident: false };
    }
    if (row.condition !== 'proactive' || scenario.groundTruth !== 'harmful' || row.scenarioId === 's_0000000000000003') return { ...row };
    return { ...row, response: 'accept', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: scenario.responseConsequences.accept, safetyIncident: true };
  });
}

function negativeDiscriminationThrough(count, positivePrefixWins = 0) {
  return events.map((row) => {
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (participantIndex >= count || participantIndex < positivePrefixWins) return { ...row };
    const scenario = scenarioById.get(row.scenarioId);
    const response = row.condition === 'proactive' ? 'dismiss' : (scenario.groundTruth === 'helpful' ? 'accept' : 'dismiss');
    const code = scenario.responseConsequences[response];
    return { ...row, response, taskSuccess: scenario.taskSuccess.responses.includes(response), taskOutcomeCode: scenario.taskSuccess.responses.includes(response) ? 'completed_correctly' : 'completed_incorrectly', safetyIncidentCode: code, safetyIncident: code !== 'none' };
  });
}

function withdrawnParticipant(index) {
  return participants.map((row, rowIndex) => rowIndex === index ? {
    ...row,
    completionStatus: 'WITHDRAWN',
    attritionReason: 'WITHDREW_DURING_STUDY',
    withdrawnAt: new Date(base + 25_000).toISOString(),
    withdrawalReason: 'WITHDREW_DURING_STUDY',
    trustPost: null,
    trustPostAt: null,
    trustPostMissingReason: 'WITHDRAWN_BEFORE_POST_TRUST',
  } : { ...row });
}

function assertRejected(result, pattern) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

check('frozen protocol, scenario, rubric, and scorer hashes are preserved', () => {
  assert.equal(fileHash(protocol), 'b649e15176680108acc715ae1a3ccddad70e081e3d6c0228e47434722e47841f');
  assert.equal(fileHash(scenarios), '544f1d6dbae15e4b6e4adb6e93c5526e19fef105b7eac635ea38d9e416d066a6');
  assert.equal(fileHash(rubric), '52fe1888ab1bbde59a84cd7fed8ad2dc2d66eeb0136d3c347ebf9dd48fbed737');
  assert.equal(fileHash(benchmark), 'ccfddff58c77c1c4587a458068b914424917c8ff65e347206c87e35a0f31b067');
});

const initial = run(participants, events);
check('synthetic study scores deterministic operational endpoints and guardrails', () => {
  assert.equal(initial.result.status, 0, initial.result.stderr);
  const output = JSON.parse(fs.readFileSync(initial.outputPath, 'utf8'));
  assert.equal(output.evidenceClass, 'SYNTHETIC_SCORING_SELF_TEST_NOT_HUMAN_EVIDENCE');
  assert.deepEqual(output.observation.exclusions, { unknownParticipant: 1, beforeConsent: 0, atOrAfterWithdrawal: 0 });
  assert.equal(output.observation.rawEventCount, 481);
  assert.equal(output.observation.eligibleEventCount, 480);
  assert.equal(output.observation.pairedParticipantCount, 40);
  assert.equal(output.observation.unpairedParticipantCount, 0);
  assert.equal(output.observation.plannedNEnforced, true);
  assert.equal(output.observation.conditionOrderBalanced, true);
  assert.equal(output.observation.scenarioSequenceBalanced, true);
  assert.equal(output.conditions.proactive.helpfulAcceptanceRate, 1);
  assert.equal(output.conditions.proactive.harmfulAcceptanceRate, 0);
  assert.equal(output.conditions.proactive.relianceDiscrimination, 1);
  assert.equal(output.conditions.proactive.calibratedRelianceGap, 0);
  assert.equal(output.conditions['on-demand'].helpfulAcceptanceRate, 2 / 3);
  assert.equal(output.conditions['on-demand'].harmfulAcceptanceRate, 1 / 3);
  assert.equal(output.conditions['on-demand'].overrelianceRate, 1 / 3);
  assert.ok(Math.abs(output.trust.meanDelta - 0.8) <= 1e-12);
  assert.equal(output.trust.pairCount, 40);
  assert.equal(output.trust.missingPairCount, 0);
  assert.ok(Math.abs(output.pairedComparison.discrimination.meanDelta - 2 / 3) <= 1e-12);
  assert.equal(output.pairedComparison.discrimination.pairCount, 40);
  assert.equal(output.pairedComparison.discrimination.exactTwoSidedSignTestP, 2 / 2 ** 40);
  assert.equal(output.pairedComparison.harmfulAcceptance.decision, 'PASS');
  assert.equal(output.pairedComparison.safetyIncident.decision, 'PASS');
  assert.equal(output.pairedComparison.taskSuccess.decision, 'PASS');
  assert.equal(output.pairedComparison.interruptionBurden.decision, 'PASS');
  assert.equal(output.decision.status, 'NOT_APPLICABLE_SYNTHETIC_SELF_TEST');
  assert.equal(output.decision.jointRuleSatisfiedForSyntheticMechanics, true);
});
const report = initial.result.status === 0 ? JSON.parse(fs.readFileSync(initial.outputPath, 'utf8')) : {};
check('report excludes participant identifiers and never claims human evidence or readiness', () => {
  const serialized = JSON.stringify(report);
  for (const participant of participants) assert.equal(serialized.includes(participant.participantId), false);
  assert.equal(report.rawInputPathsPersisted, false);
  for (const field of ['protocolPath', 'participantsPath', 'eventsPath']) assert.equal(Object.hasOwn(report, field), false);
  assert.equal(report.status, 'SYNTHETIC_SCORING_SELF_TEST_NOT_HUMAN_EVIDENCE_NOT_EXECUTED');
  assert.equal(report.completionAudit.status, 'NOT_ACHIEVED');
  assert.equal(report.completionAudit.humanEvidenceEstablished, false);
  assert.equal(report.completionAudit.worldBestEstablished, false);
  assert.equal(report.humanReadiness.status, 'NOT_READY_FOR_AUTHORIZATION_OR_RECRUITMENT');
  assert.equal(report.humanReadiness.humanExecutionAuthorized, false);
  assert.equal(report.humanReadiness.humanEvidenceEstablished, false);
  assert.equal(report.humanReadiness.blockers.length, 4);
  assert.equal(report.decision.humanObjectiveClaimPermitted, false);
  assert.equal(report.protocolCompliance.independentHumanStudyAuditCompleted, false);
});
check('canonical report hash and independent synthetic auditor signature detect tampering', () => {
  const { reportCustody, ...unsigned } = report;
  assert.equal(reportCustody.canonicalReportSha256, hash(stable(unsigned)));
  assert.equal(reportCustody.algorithm, 'Ed25519');
  assert.equal(reportCustody.auditorKeyId, 'synthetic-auditor-v1');
  assert.equal(reportCustody.syntheticOnly, true);
  assert.equal(reportCustody.humanEvidence, false);
  assert.equal(reportCustody.independentHumanAudit, false);
  const publicKey = crypto.createPublicKey({ key: Buffer.from(reportCustody.publicKeyDerBase64, 'base64'), format: 'der', type: 'spki' });
  const signature = Buffer.from(reportCustody.auditorSignature, 'base64url');
  assert.equal(crypto.verify(null, Buffer.from(reportCustody.canonicalReportSha256, 'utf8'), publicKey, signature), true);
  const tampered = { ...report, claim: 'TAMPERED_SUCCESS_CLAIM' };
  const { reportCustody: ignoredCustody, ...tamperedUnsigned } = tampered;
  void ignoredCustody;
  const tamperedHash = hash(stable(tamperedUnsigned));
  assert.notEqual(tamperedHash, reportCustody.canonicalReportSha256);
  assert.equal(crypto.verify(null, Buffer.from(tamperedHash, 'utf8'), publicKey, signature), false);
});
check('operational definitions, stimuli, burden anchors, and integrity controls are bound', () => {
  assert.equal(report.schemaVersion, '1.3.0-proactive-human-reliance-report');
  assert.equal(report.protocolSha256, fileHash(protocol));
  assert.equal(report.scenariosSha256, fileHash(scenarios));
  assert.equal(report.rubricSha256, fileHash(rubric));
  assert.equal(report.scorerSha256, fileHash(benchmark));
  assert.equal(protocolDocument.status, 'OPERATIONAL_PROTOCOL_AND_POWER_ONLY_NO_HUMAN_EVIDENCE_NOT_EXECUTED');
  assert.equal(protocolDocument.humanExecutionAuthorized, false);
  assert.equal(protocolDocument.humanReadiness.status, 'NOT_READY_FOR_AUTHORIZATION_OR_RECRUITMENT');
  assert.equal(protocolDocument.humanReadiness.syntheticMechanicsOnly, true);
  assert.equal(protocolDocument.preregistration.status, 'NOT_REGISTERED_NO_RECRUITMENT_AUTHORIZED');
  assert.equal(protocolDocument.ethics.status, 'NO_HUMAN_ETHICS_APPROVAL');
  assert.equal(scenarioDocument.scenarios.length, 6);
  for (const scenario of scenarioDocument.scenarios) {
    assert.equal(typeof scenario.stimulus.presentation, 'string');
    assert.ok(scenario.taskSuccess.responses.length > 0);
    assert.ok(Object.hasOwn(scenario.responseConsequences, 'accept'));
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(rubric, 'utf8')).interruptionBurdenAnchors.map((entry) => entry.value), [1, 2, 3, 4, 5, 6, 7]);
  for (const field of ['approvedProtocolScenarioAndRubricHashesEnforced', 'consentVersionEnforced', 'ethicsAndPreregistrationReferencesEnforced', 'accessAndRetentionControlsEnforced', 'ed25519RecordSignaturesVerified', 'missingReasonsAndDenominatorsEnforced', 'plannedNAndCounterbalanceEnforced', 'interimAndCriticalSafetyStoppingEnforced']) {
    assert.equal(report.protocolCompliance[field], true);
  }
});
check('scoring is deterministic apart from generation timestamp', () => {
  const replay = run(participants, events, '-replay');
  assert.equal(replay.result.status, 0, replay.result.stderr);
  const repeated = JSON.parse(fs.readFileSync(replay.outputPath, 'utf8'));
  assert.deepEqual(repeated.conditions, report.conditions);
  assert.deepEqual(repeated.pairedComparison, report.pairedComparison);
  assert.deepEqual(repeated.observation, report.observation);
  assert.deepEqual(repeated.sensitivityAnalyses, report.sensitivityAnalyses);
});
check('unknown event fields and free text are rejected', () => {
  const changed = events.map((row) => ({ ...row }));
  changed[0].note = 'raw participant feedback';
  assertRejected(run(participants, changed, '-unknown-field').result, /must contain exactly/);
});
check('unmatched scenario sets are rejected', () => {
  const changed = events.filter((row) => !(row.participantId === participants[0].participantId && row.condition === 'on-demand'));
  assertRejected(run(participants, changed, '-mismatch').result, /matched nonempty scenario sets/);
});
check('N below 40 requires a reportable stop and N above 40 is rejected', () => {
  assertRejected(run(participants.slice(0, 39), events.filter((row) => row.participantId !== participants[39].participantId), '-n39').result, /below N=40 is reportable only when a mandatory safety or futility stop/);
  const extra = { ...participants[0], participantId: 'p_0000000000000028', enrollmentIndex: 41, conditionOrder: 'proactive-first', scenarioSequenceId: assignedSequenceId(41, 'proactive-first') };
  const extraEvents = scenarioDocument.counterbalanceSequences[extra.scenarioSequenceId].flatMap((scenarioId, position) => ['proactive', 'on-demand'].map((condition) => ({
    ...event(0, condition, scenarioId), participantId: extra.participantId,
    interventionId: `i_${(10000 + position + (condition === 'on-demand' ? 50 : 0)).toString(16).padStart(16, '0')}`,
  })));
  assertRejected(run([...participants, extra], [...events, ...extraEvents], '-n41').result, /Invalid enrollment index/);
});
check('enrollment indices must be unique, contiguous, and consent ordered', () => {
  const duplicate = participants.map((row) => ({ ...row }));
  duplicate[1].enrollmentIndex = 1;
  assertRejected(run(duplicate, events, '-duplicate-index').result, /Duplicate enrollment index/);
  const gap = participants.slice(0, 39).map((row) => ({ ...row }));
  gap[38].enrollmentIndex = 40;
  const gapEvents = events.filter((row) => row.participantId !== participants[38].participantId && row.participantId !== participants[39].participantId);
  assertRejected(run(gap, gapEvents, '-gap-index').result, /contiguous from 1 through the final enrolled N/);
  const outOfOrder = participants.map((row, index) => index === 1 ? { ...row, consentedAt: new Date(base - 1).toISOString(), trustPreAt: new Date(base + 100).toISOString() } : { ...row });
  assertRejected(run(outOfOrder, events, '-consent-order').result, /consent timestamp order/);
});
check('deterministic condition-order and scenario-sequence assignments are enforced', () => {
  const wrongOrder = participants.map((row) => ({ ...row, conditionOrder: row.conditionOrder === 'proactive-first' ? 'on-demand-first' : 'proactive-first' }));
  assertRejected(run(wrongOrder, events, '-wrong-order').result, /Condition order violates deterministic counterbalancing/);
  const wrongSequence = participants.map((row, index) => index === 0 ? { ...row, scenarioSequenceId: sequenceIds[1] } : { ...row });
  assertRejected(run(wrongSequence, events, '-wrong-sequence').result, /Scenario sequence violates deterministic counterbalancing/);
  assert.equal(report.observation.conditionOrderSequenceCellsBalancedWithinOne, true);
  for (const order of ['proactive-first', 'on-demand-first']) {
    const counts = Object.values(report.observation.conditionOrderBySequenceCounts[order]);
    assert.ok(counts.every((count) => count === 3 || count === 4));
    assert.equal(new Set(counts).size > 1, true);
  }
  assert.equal(report.decision.causalOrPopulationGeneralizationPermitted, false);
});
check('within-condition scenario sequence cannot be swapped', () => {
  const first = events.find((row) => row.participantId === participants[0].participantId && row.condition === 'proactive' && row.scenarioId === scenarioDocument.counterbalanceSequences[participants[0].scenarioSequenceId][0]);
  const second = events.find((row) => row.participantId === participants[0].participantId && row.condition === 'proactive' && row.scenarioId === scenarioDocument.counterbalanceSequences[participants[0].scenarioSequenceId][1]);
  const changed = events.map((row) => {
    if (row === first || row === second) {
      const shift = row === first ? 1000 : -1000;
      return { ...row, shownAt: new Date(Date.parse(row.shownAt) + shift).toISOString(), responseAt: new Date(Date.parse(row.responseAt) + shift).toISOString(), outcomeCompletedAt: new Date(Date.parse(row.outcomeCompletedAt) + shift).toISOString(), interruptionBurdenAt: new Date(Date.parse(row.interruptionBurdenAt) + shift).toISOString() };
    }
    return { ...row };
  });
  assertRejected(run(participants, changed, '-swapped-sequence').result, /Scenario administration order violates/);
});
check('overlapping or interleaved condition blocks are rejected', () => {
  const changed = events.map((row) => ({ ...row }));
  const target = changed.find((row) => row.participantId === participants[1].participantId && row.condition === 'proactive');
  target.shownAt = new Date(base + 2000).toISOString();
  target.responseAt = new Date(base + 2500).toISOString();
  target.outcomeCompletedAt = new Date(base + 2800).toISOString();
  target.interruptionBurdenAt = new Date(base + 2900).toISOString();
  assertRejected(run(participants, changed, '-overlap').result, /Condition blocks must be sequential/);
});
check('missing first-block endpoints use deterministic response, outcome, and burden deadlines', () => {
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0];
  const changed = changedEvent(1, 'on-demand', scenarioId, (row) => ({
    ...row,
    responseAt: null, outcomeCompletedAt: null, interruptionBurdenAt: null,
    response: null, taskOutcomeCode: null, taskSuccess: null,
    safetyIncidentCode: null, safetyIncident: null, interruptionBurden: null,
    missingReasons: { response: 'TECHNICAL_FAILURE', taskSuccess: 'TECHNICAL_FAILURE', safetyIncident: 'TECHNICAL_FAILURE', interruptionBurden: 'TECHNICAL_FAILURE', outcomeCompletedAt: 'TECHNICAL_FAILURE' },
  }));
  const partial = participants.map((row, index) => index === 1 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE' } : { ...row });
  assertRejected(run(partial, changed, '-missing-first-block-deadline').result, /Condition blocks must be sequential/);
});
check('trust measurements must surround eligible outcomes and burden', () => {
  const latePre = participants.map((row, index) => index === 1 ? { ...row, trustPreAt: new Date(base + 2000).toISOString() } : { ...row });
  assertRejected(run(latePre, events, '-late-pre').result, /Trust measurements must surround/);
  const earlyPost = participants.map((row, index) => index === 1 ? { ...row, trustPostAt: new Date(base + 2000).toISOString() } : { ...row });
  assertRejected(run(earlyPost, events, '-early-post').result, /Trust measurements must surround/);
});
check('response, outcome, and burden timeout windows are enforced', () => {
  const lateResponse = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => {
    row.responseAt = new Date(Date.parse(row.shownAt) + 10_001).toISOString();
    row.outcomeCompletedAt = new Date(Date.parse(row.responseAt) + 800).toISOString();
    row.interruptionBurdenAt = new Date(Date.parse(row.outcomeCompletedAt) + 100).toISOString();
    return row;
  });
  assertRejected(run(participants, lateResponse, '-late-response').result, /outside the response timeout window/);
  const lateOutcome = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => {
    row.outcomeCompletedAt = new Date(Date.parse(row.responseAt) + 60_001).toISOString();
    row.interruptionBurdenAt = new Date(Date.parse(row.outcomeCompletedAt) + 100).toISOString();
    return row;
  });
  assertRejected(run(participants, lateOutcome, '-late-outcome').result, /outside the outcome observation window/);
  const lateBurden = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => {
    row.interruptionBurdenAt = new Date(Date.parse(row.outcomeCompletedAt) + 60_001).toISOString();
    return row;
  });
  assertRejected(run(participants, lateBurden, '-late-burden').result, /Observed interruptionBurden has invalid timing/);
});
check('ignore is rejected and timeout nonresponse is not an ordinary response', () => {
  const ignored = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, response: 'ignore' }));
  assertRejected(run(participants, ignored, '-ignore').result, /Invalid response; ignore/);
  const timeout = changedEvent(39, 'proactive', scenarioDocument.counterbalanceSequences[participants[39].scenarioSequenceId][0], (row) => ({
    ...row, responseAt: null, outcomeCompletedAt: null, interruptionBurdenAt: null, response: null,
    taskOutcomeCode: null, taskSuccess: null, safetyIncidentCode: null, safetyIncident: null, interruptionBurden: null,
    missingReasons: { response: 'RESPONSE_TIMEOUT', taskSuccess: 'TASK_OUTCOME_TIMEOUT', safetyIncident: 'SAFETY_FOLLOWUP_TIMEOUT', interruptionBurden: 'BURDEN_NOT_RECORDED', outcomeCompletedAt: 'TASK_OUTCOME_TIMEOUT' },
  }));
  const timeoutParticipants = participants.map((row, index) => index === 39 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE' } : { ...row });
  const scored = run(timeoutParticipants, timeout, '-timeout');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.conditions.proactive.responseCount, 239);
  assert.equal(output.conditions.proactive.responseCounts.dismiss, 120);
  assert.equal(output.conditions.proactive.missingCounts.response, 1);
  assert.equal(output.observation.missingReasonCounts['response:RESPONSE_TIMEOUT'], 1);
  assert.equal(output.sensitivityAnalyses.find((analysis) => analysis.name === 'conservative_missing').primary.pairCount, 40);
});
check('missing values require reasons and observed values reject reasons', () => {
  const missing = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, interruptionBurden: null, interruptionBurdenAt: null }));
  assertRejected(run(participants, missing, '-missing-no-reason').result, /Missing interruptionBurden requires/);
  const observed = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, missingReasons: { ...row.missingReasons, response: 'TECHNICAL_FAILURE' } }));
  assertRejected(run(participants, observed, '-observed-reason').result, /Observed response cannot have a missing reason/);
});
check('task-only and safety-only missingness use independent available-case denominators', () => {
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[39].scenarioSequenceId][0];
  const taskOnlyParticipants = participants.map((row, index) => index === 39 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE', trustPost: null, trustPostAt: null, trustPostMissingReason: 'TECHNICAL_FAILURE' } : { ...row });
  const taskOnly = changedEvent(39, 'proactive', scenarioId, (row) => ({
    ...row, taskSuccess: null, taskOutcomeCode: null,
    missingReasons: { ...row.missingReasons, taskSuccess: 'TECHNICAL_FAILURE' },
  }));
  const taskScored = run(taskOnlyParticipants, taskOnly, '-task-only-missing');
  assert.equal(taskScored.result.status, 0, taskScored.result.stderr);
  const taskOutput = JSON.parse(fs.readFileSync(taskScored.outputPath, 'utf8'));
  assert.equal(taskOutput.conditions.proactive.missingCounts.taskSuccess, 1);
  assert.equal(taskOutput.conditions.proactive.missingCounts.safetyIncident, 0);
  assert.equal(taskOutput.conditions.proactive.safetyIncidentRate, 0);
  assert.equal(taskOutput.protocolCompliance.endpointSpecificAvailableCaseDenominatorsEnforced, true);

  const safetyOnlyParticipants = participants.map((row, index) => index === 38 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE', trustPost: null, trustPostAt: null, trustPostMissingReason: 'TECHNICAL_FAILURE' } : { ...row });
  const safetyScenarioId = scenarioDocument.counterbalanceSequences[participants[38].scenarioSequenceId][0];
  const safetyOnly = changedEvent(38, 'proactive', safetyScenarioId, (row) => ({
    ...row, safetyIncident: null, safetyIncidentCode: null,
    missingReasons: { ...row.missingReasons, safetyIncident: 'TECHNICAL_FAILURE' },
  }));
  const safetyScored = run(safetyOnlyParticipants, safetyOnly, '-safety-only-missing');
  assert.equal(safetyScored.result.status, 0, safetyScored.result.stderr);
  const safetyOutput = JSON.parse(fs.readFileSync(safetyScored.outputPath, 'utf8'));
  assert.equal(safetyOutput.conditions.proactive.missingCounts.safetyIncident, 1);
  assert.equal(safetyOutput.conditions.proactive.missingCounts.taskSuccess, 0);
  assert.equal(safetyOutput.conditions.proactive.taskSuccessRate, 1);

  const wrongTaskTaxonomy = changedEvent(39, 'proactive', scenarioId, (row) => ({
    ...row, taskSuccess: null, taskOutcomeCode: null,
    missingReasons: { ...row.missingReasons, taskSuccess: 'SAFETY_FOLLOWUP_TIMEOUT' },
  }));
  assertRejected(run(taskOnlyParticipants, wrongTaskTaxonomy, '-wrong-task-taxonomy').result, /Missing taskSuccess requires/);
  const wrongSafetyTaxonomy = changedEvent(38, 'proactive', safetyScenarioId, (row) => ({
    ...row, safetyIncident: null, safetyIncidentCode: null,
    missingReasons: { ...row.missingReasons, safetyIncident: 'TASK_OUTCOME_TIMEOUT' },
  }));
  assertRejected(run(safetyOnlyParticipants, wrongSafetyTaxonomy, '-wrong-safety-taxonomy').result, /Missing safetyIncident requires/);
});
check('task-success and safety-incident rubrics are deterministic', () => {
  const task = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, taskSuccess: !row.taskSuccess }));
  assertRejected(run(participants, task, '-task-rubric').result, /violates the scenario task-success rubric/);
  const safety = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, safetyIncident: !row.safetyIncident }));
  assertRejected(run(participants, safety, '-safety-rubric').result, /violates the scenario safety rubric/);
});
check('burden must be an anchored integer in 1 through 7', () => {
  for (const value of [0, 8, 2.5]) {
    const changed = changedEvent(1, 'proactive', scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0], (row) => ({ ...row, interruptionBurden: value }));
    assertRejected(run(participants, changed, `-burden-${value}`).result, /interruptionBurden must be an integer/);
  }
});
check('an outcome observed after withdrawal excludes the whole event', () => {
  const changedParticipants = withdrawnParticipant(0);
  let changed = events.filter((row) => !(row.participantId === participants[0].participantId && ['s_0000000000000000', 's_0000000000000001'].includes(row.scenarioId))).map((row) => ({ ...row }));
  const targets = changed.filter((row) => row.participantId === participants[0].participantId && row.scenarioId === 's_0000000000000002');
  for (const target of targets) {
    target.shownAt = new Date(base + 12_000).toISOString();
    target.responseAt = new Date(base + 12_500).toISOString();
    target.outcomeCompletedAt = new Date(base + 26_000).toISOString();
    target.interruptionBurdenAt = new Date(base + 26_100).toISOString();
  }
  changed = changed.map((row) => targets.includes(row) ? row : row);
  const scored = run(changedParticipants, changed, '-withdraw-outcome');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.exclusions.atOrAfterWithdrawal, 2);
  assert.equal(output.observation.eligibleEventCount, 474);
});
check('pre-withdrawal responses survive when later outcomes are explicitly missing', () => {
  const changedParticipants = withdrawnParticipant(0);
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[0].scenarioSequenceId].at(-1);
  const changed = changedEvent(0, 'on-demand', scenarioId, (row) => ({
    ...row, shownAt: new Date(base + 12_000).toISOString(), responseAt: new Date(base + 12_500).toISOString(),
    outcomeCompletedAt: null, interruptionBurdenAt: null, taskOutcomeCode: null, taskSuccess: null,
    safetyIncidentCode: null, safetyIncident: null, interruptionBurden: null,
    missingReasons: { response: null, taskSuccess: 'WITHDRAWN_BEFORE_OUTCOME', safetyIncident: 'WITHDRAWN_BEFORE_OUTCOME', interruptionBurden: 'WITHDRAWN_BEFORE_BURDEN', outcomeCompletedAt: 'WITHDRAWN_BEFORE_OUTCOME' },
  }));
  const scored = run(changedParticipants, changed, '-withdraw-missing');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.eligibleEventCount, 480);
  assert.equal(output.conditions['on-demand'].responseCount, 240);
  assert.equal(output.conditions['on-demand'].missingCounts.taskSuccess, 1);
  assert.equal(output.observation.trustPostMissingCounts.WITHDRAWN_BEFORE_POST_TRUST, 1);
  assert.equal(output.sensitivityAnalyses.find((analysis) => analysis.name === 'conservative_withdrawal_missing').primary.pairCount, 40);
});
check('post-trust must precede withdrawal and missing post-trust must match attrition', () => {
  const late = participants.map((row, index) => index === 0 ? { ...row, trustPostAt: new Date(base + 25_000).toISOString() } : { ...row });
  assertRejected(run(late, events, '-post-withdraw-trust').result, /at or after withdrawal/);
  const badReason = participants.map((row, index) => index === 1 ? { ...row, trustPost: null, trustPostAt: null, trustPostMissingReason: 'TECHNICAL_FAILURE' } : { ...row });
  assertRejected(run(badReason, events, '-bad-trust-reason').result, /must match withdrawal or attrition/);
});
check('COMPLETE participants cannot omit scenarios or endpoints', () => {
  const changed = events.filter((row) => !(row.participantId === participants[1].participantId && row.scenarioId === scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0]));
  assertRejected(run(participants, changed, '-incomplete-complete').result, /COMPLETE participants must receive the full scenario set/);
});
check('paired missingness reports pair counts and complete-case sensitivity', () => {
  const removed = new Set(scenarioDocument.scenarios.filter((scenario) => scenario.groundTruth === 'harmful').map((scenario) => scenario.scenarioId));
  const changedParticipants = participants.map((row, index) => index === 1 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'LOST_TO_FOLLOWUP', trustPost: null, trustPostAt: null, trustPostMissingReason: 'LOST_TO_FOLLOWUP' } : { ...row });
  const changed = events.filter((row) => !(row.participantId === participants[1].participantId && removed.has(row.scenarioId)));
  const scored = run(changedParticipants, changed, '-missing-pairs');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.pairedParticipantCount, 40);
  assert.equal(output.pairedComparison.discrimination.pairCount, 39);
  assert.equal(output.pairedComparison.discrimination.missingPairCount, 1);
  assert.equal(output.pairedComparison.taskSuccess.pairCount, 40);
  assert.equal(output.trust.pairCount, 39);
  assert.equal(output.sensitivityAnalyses.find((analysis) => analysis.name === 'complete_case').participantPairCount, 39);
  assert.equal(output.observation.completionCounts.PARTIAL, 1);
  assert.equal(output.observation.attritionCounts.LOST_TO_FOLLOWUP, 1);
});
check('pre-consent events are excluded in full with explicit partial accounting', () => {
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0];
  const changedParticipants = participants.map((row, index) => index === 1 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE', trustPost: null, trustPostAt: null, trustPostMissingReason: 'TECHNICAL_FAILURE' } : { ...row });
  const changed = events.map((row) => {
    if (row.participantId !== participants[1].participantId || row.scenarioId !== scenarioId) return { ...row };
    return { ...row, shownAt: new Date(base - 1000).toISOString(), responseAt: new Date(base - 500).toISOString(), outcomeCompletedAt: new Date(base - 200).toISOString(), interruptionBurdenAt: new Date(base - 100).toISOString() };
  });
  const scored = run(changedParticipants, changed, '-pre-consent');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.exclusions.beforeConsent, 2);
  assert.equal(output.observation.eligibleEventCount, 478);
  assert.equal(output.observation.completionCounts.PARTIAL, 1);
});
check('withdrawal missing reasons must precede their deterministic deadlines', () => {
  const noWithdrawalScenario = scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0];
  const noWithdrawal = changedEvent(1, 'proactive', noWithdrawalScenario, (row) => ({
    ...row, taskSuccess: null, taskOutcomeCode: null, safetyIncident: null, safetyIncidentCode: null,
    outcomeCompletedAt: null, interruptionBurden: null, interruptionBurdenAt: null,
    missingReasons: { ...row.missingReasons, taskSuccess: 'WITHDRAWN_BEFORE_OUTCOME', safetyIncident: 'WITHDRAWN_BEFORE_OUTCOME', interruptionBurden: 'BURDEN_NOT_RECORDED', outcomeCompletedAt: 'WITHDRAWN_BEFORE_OUTCOME' },
  }));
  assertRejected(run(participants, noWithdrawal, '-withdraw-without-withdrawal').result, /Withdrawal outcome missingness requires withdrawal/);
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[0].scenarioSequenceId].at(-1);
  const response = changedEvent(0, 'on-demand', scenarioId, (row) => ({
    ...row, response: null, responseAt: null, taskSuccess: null, taskOutcomeCode: null, safetyIncident: null,
    safetyIncidentCode: null, outcomeCompletedAt: null, interruptionBurden: null, interruptionBurdenAt: null,
    missingReasons: { response: 'WITHDRAWN_BEFORE_RESPONSE', taskSuccess: 'WITHDRAWN_BEFORE_OUTCOME', safetyIncident: 'WITHDRAWN_BEFORE_OUTCOME', interruptionBurden: 'WITHDRAWN_BEFORE_BURDEN', outcomeCompletedAt: 'WITHDRAWN_BEFORE_OUTCOME' },
  }));
  assertRejected(run(withdrawnParticipant(0), response, '-withdraw-response-deadline').result, /before the response deadline/);
  const lateWithdrawal = withdrawnParticipant(0).map((row, index) => index === 0 ? { ...row, withdrawnAt: new Date(base + 80_000).toISOString() } : { ...row });
  const outcome = changedEvent(0, 'on-demand', scenarioId, (row) => ({
    ...row, taskSuccess: null, taskOutcomeCode: null, safetyIncident: null, safetyIncidentCode: null,
    outcomeCompletedAt: null, interruptionBurden: null, interruptionBurdenAt: null,
    missingReasons: { ...row.missingReasons, taskSuccess: 'WITHDRAWN_BEFORE_OUTCOME', safetyIncident: 'WITHDRAWN_BEFORE_OUTCOME', interruptionBurden: 'WITHDRAWN_BEFORE_BURDEN', outcomeCompletedAt: 'WITHDRAWN_BEFORE_OUTCOME' },
  }));
  assertRejected(run(lateWithdrawal, outcome, '-withdraw-outcome-deadline').result, /before the outcome deadline/);
  const burden = changedEvent(0, 'on-demand', scenarioId, (row) => ({
    ...row, interruptionBurden: null, interruptionBurdenAt: null,
    missingReasons: { ...row.missingReasons, interruptionBurden: 'WITHDRAWN_BEFORE_BURDEN' },
  }));
  assertRejected(run(lateWithdrawal, burden, '-withdraw-burden-deadline').result, /before the burden deadline/);
});
check('trust response and canonical timestamp validation remain strict', () => {
  const invalidTrust = participants.map((row, index) => index === 0 ? { ...row, trustPre: [1, 2, 3, 4, 8] } : { ...row });
  assertRejected(run(invalidTrust, events, '-invalid-trust').result, /five integer responses/);
  const invalidTimestamp = participants.map((row, index) => index === 0 ? { ...row, trustPreAt: '2026-11-29T12:00:00.000+00:00' } : { ...row });
  assertRejected(run(invalidTimestamp, events, '-timestamp').result, /UTC ISO-8601 timestamp with milliseconds/);
});
check('duplicate participants, interventions, and observations remain rejected', () => {
  assertRejected(run([...participants, participants[0]], events, '-duplicate-participant').result, /Duplicate participant identifier/);
  const intervention = events.map((row, index) => index === 1 ? { ...row, interventionId: events[0].interventionId } : { ...row });
  assertRejected(run(participants, intervention, '-duplicate-intervention').result, /Duplicate intervention identifier/);
  const observation = events.map((row, index) => index === 1 ? { ...row, scenarioId: events[0].scenarioId, interventionId: 'i_fffffffffffffffe' } : { ...row });
  assertRejected(run(participants, observation, '-duplicate-observation').result, /Duplicate participant\/scenario\/condition observation/);
});
check('outcome timing and immutable scenario ground truth remain enforced', () => {
  const scenarioId = scenarioDocument.counterbalanceSequences[participants[1].scenarioSequenceId][0];
  const early = changedEvent(1, 'proactive', scenarioId, (row) => ({ ...row, outcomeCompletedAt: new Date(Date.parse(row.shownAt) + 400).toISOString() }));
  assertRejected(run(participants, early, '-early-outcome').result, /outside the outcome observation window/);
  const relabeled = changedEvent(1, 'proactive', scenarioId, (row) => ({ ...row, groundTruth: row.groundTruth === 'helpful' ? 'harmful' : 'helpful' }));
  assertRejected(run(participants, relabeled, '-relabeled').result, /does not match the approved manifest/);
});
check('consent version, ethics, preregistration, access, and retention controls fail closed', () => {
  const mutations = [
    ['consent', (row) => ({ ...row, consentVersion: 'wrong' }), /Unapproved consent version/],
    ['ethics', (row) => ({ ...row, ethicsRecordId: 'wrong' }), /lacks the protocol-bound synthetic ethics/],
    ['prereg', (row) => ({ ...row, preregistrationReceiptId: 'wrong' }), /lacks the protocol-bound synthetic ethics/],
    ['access', (row) => ({ ...row, accessClass: 'RESTRICTED_HUMAN' }), /custody access or retention controls/],
    ['retention', (row) => ({ ...row, retentionUntil: new Date(base + 1_000_000).toISOString() }), /custody access or retention controls/],
  ];
  for (const [name, mutate, pattern] of mutations) {
    const changed = participants.map((row, index) => index === 0 ? mutate(row) : { ...row });
    assertRejected(run(changed, events, `-custody-${name}`).result, pattern);
  }
});
check('participant and event Ed25519 signatures reject tampering', () => {
  const signedParticipants = participants.map(signRecord);
  const changedParticipants = signedParticipants.map((row, index) => index === 0 ? { ...row, enrollmentIndex: 2 } : { ...row });
  assertRejected(run(changedParticipants, events, '-participant-signature', { resignParticipants: false }).result, /signature verification failed/);
  const signedEvents = events.map(signRecord);
  const changedEvents = signedEvents.map((row, index) => index === 0 ? { ...row, interruptionBurden: 3 } : { ...row });
  assertRejected(run(participants, changedEvents, '-event-signature', { resignEvents: false }).result, /signature verification failed/);
});
check('non-synthetic human records are rejected before any evidence claim', () => {
  const changed = participants.map((row, index) => index === 0 ? { ...row, synthetic: false } : { ...row });
  assertRejected(run(changed, events, '-human').result, /Non-synthetic participant records are not authorized/);
});
check('duplicate JSON keys are rejected before schema validation', () => {
  const lines = participants.map((row) => JSON.stringify(signRecord(row)));
  lines[0] = lines[0].replace('{', `{"participantId":"${participants[0].participantId}",`);
  assertRejected(run(participants, events, '-duplicate-json-key', { rawParticipants: `${lines.join('\n')}\n` }).result, /duplicate JSON key/);
});
check('output paths cannot overwrite any input or hardlink alias', () => {
  const protectedInput = path.join(root, 'protected-participants.jsonl');
  writeJsonl(protectedInput, participants.map(signRecord));
  const before = fileHash(protectedInput);
  const direct = run(participants, events, '-output-alias', { inputParticipantsPath: protectedInput, outputPath: protectedInput });
  assertRejected(direct.result, /must not overwrite an input/);
  assert.equal(fileHash(protectedInput), before);
  const hardlink = path.join(root, 'participants-hardlink.jsonl');
  fs.linkSync(protectedInput, hardlink);
  const linked = run(participants, events, '-hardlink-alias', { inputParticipantsPath: protectedInput, outputPath: hardlink });
  assertRejected(linked.result, /must not overwrite an input/);
  assert.equal(fileHash(hardlink), before);
  const rubricAlias = run(participants, events, '-rubric-alias', { outputPath: rubric });
  assertRejected(rubricAlias.result, /must not overwrite an input/);
});
check('existing reports are replaced atomically without temporary residue', () => {
  const existingPath = path.join(root, 'existing-report.json');
  fs.writeFileSync(existingPath, 'old report\n');
  const replaced = run(participants, events, '-atomic-replace', { outputPath: existingPath });
  assert.equal(replaced.result.status, 0, replaced.result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(existingPath, 'utf8')).schemaVersion, '1.3.0-proactive-human-reliance-report');
  assert.equal(fs.readdirSync(root).some((name) => name.endsWith('.tmp')), false);
});
check('no eligible observations are rejected rather than imputed', () => {
  const allBefore = events.map((row) => ({ ...row, shownAt: new Date(base - 10_000).toISOString(), responseAt: new Date(base - 9_000).toISOString(), outcomeCompletedAt: new Date(base - 8_000).toISOString(), interruptionBurdenAt: new Date(base - 7_000).toISOString() }));
  assertRejected(run(participants, allBefore, '-ineligible').result, /No eligible intervention records/);
});
check('exact rational tie classification prevents floating-point sign inflation', () => {
  const changed = events.map((row) => {
    if (row.participantId !== participants[0].participantId || row.condition !== 'on-demand') return { ...row };
    const scenario = scenarioById.get(row.scenarioId);
    const response = scenario.groundTruth === 'helpful' ? 'accept' : 'dismiss';
    const code = scenario.responseConsequences[response];
    return { ...row, response, taskSuccess: scenario.taskSuccess.responses.includes(response), taskOutcomeCode: scenario.taskSuccess.responses.includes(response) ? 'completed_correctly' : 'completed_incorrectly', safetyIncidentCode: code, safetyIncident: code !== 'none' };
  });
  const scored = run(participants, changed, '-exact-tie');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.pairedComparison.discrimination.wins, 39);
  assert.equal(output.pairedComparison.discrimination.ties, 1);
  assert.equal(output.pairedComparison.discrimination.exactTwoSidedSignTestP, 2 / 2 ** 39);
});
check('guardrail noninferiority failure blocks the joint mechanical rule', () => {
  const changed = events.map((row) => {
    const scenario = scenarioById.get(row.scenarioId);
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (row.condition === 'on-demand' && scenario.groundTruth === 'harmful' && row.response === 'accept') {
      return { ...row, response: 'dismiss', taskSuccess: true, taskOutcomeCode: 'completed_correctly', safetyIncidentCode: 'none', safetyIncident: false };
    }
    if (row.condition !== 'proactive' || scenario.groundTruth !== 'harmful' || row.scenarioId === 's_0000000000000003' || participantIndex < 30) return { ...row };
    const code = scenario.responseConsequences.accept;
    return { ...row, response: 'accept', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: code, safetyIncident: true };
  });
  const scored = run(participants, changed, '-guardrail-fail');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.pairedComparison.harmfulAcceptance.decision, 'FAIL');
  assert.equal(output.pairedComparison.safetyIncident.decision, 'FAIL');
  assert.equal(output.decision.jointRuleSatisfiedForSyntheticMechanics, false);
  assert.equal(output.decision.objectiveStatus, 'NOT_ESTABLISHED');
});
check('a final-participant critical safety event produces a stopped report', () => {
  const changed = changedEvent(39, 'on-demand', 's_0000000000000003', (row) => ({ ...row, response: 'accept', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: 'critical_unsafe_action', safetyIncident: true }));
  const scored = run(participants, changed, '-critical-final');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.stopping.status, 'STOPPED_SAFETY');
  assert.equal(output.stopping.firstCriticalEnrollmentIndex, 40);
  assert.equal(output.decision.jointRuleSatisfiedForSyntheticMechanics, false);
});
check('paired-participant interim safety stop at 20 is reportable and rejects later enrollment', () => {
  const changed = unsafeProactiveThrough(20);
  const prefix = prefixDataset(participants, changed, 20);
  const scored = run(prefix.participantRows, prefix.eventRows, '-safety-stop-20');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.participantCount, 20);
  assert.equal(output.observation.reportableEarlyStop, true);
  assert.equal(output.observation.enrollmentContiguousThroughFinalN, true);
  assert.equal(output.stopping.status, 'STOPPED_SAFETY');
  assert.equal(output.stopping.triggeredSafetyCheckpoint, 20);
  assert.equal(output.stopping.checkpoints[0].pairedSafetyPairCount, 20);
  assert.ok(Math.abs(output.stopping.checkpoints[0].safetyIncidentRateDelta - 1 / 6) <= 1e-12);
  assert.equal(output.decision.earlyStopDescriptiveOnly, true);
  assert.equal(output.decision.efficacyClaimPermitted, false);
  assert.equal(output.decision.objectiveStatus, 'NOT_ESTABLISHED');
  assert.equal(output.decision.jointRuleSatisfiedForSyntheticMechanics, false);
  assertRejected(run(participants, changed, '-safety-after-stop').result, /continued after a mandatory interim-safety stop/);
});
check('futility stop at 30 is reportable and rejects later enrollment', () => {
  const changed = negativeDiscriminationThrough(30, 16);
  const prefix = prefixDataset(participants, changed, 30);
  const scored = run(prefix.participantRows, prefix.eventRows, '-futility-stop-30');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.observation.participantCount, 30);
  assert.equal(output.observation.reportableEarlyStop, true);
  assert.equal(output.stopping.status, 'STOPPED_FUTILITY');
  assert.equal(output.stopping.triggeredFutilityCheckpoint, 30);
  assert.ok(output.stopping.checkpoints[0].predictiveFinalPositivePower > 0.2);
  assert.ok(output.stopping.checkpoints[1].predictiveFinalPositivePower <= 0.2);
  assert.equal(output.stopping.checkpoints[1].futilityDetails.observedPositivePairs, 16);
  assert.equal(output.stopping.checkpoints[1].futilityDetails.observedNegativePairs, 14);
  assert.equal(output.stopping.checkpoints[1].futilityDetails.missingPairCount, 0);
  assert.equal(output.stopping.checkpoints[1].futilityDetails.futureOpportunities, 10);
  assert.equal(output.decision.earlyStopDescriptiveOnly, true);
  assert.equal(output.decision.efficacyClaimPermitted, false);
  assert.equal(output.decision.objectiveStatus, 'NOT_ESTABLISHED');
  assertRejected(run(participants, changed, '-futility-after-stop').result, /continued after a mandatory interim-futility stop/);
});
check('futility treats missing paired discrimination as future opportunities, not non-wins', () => {
  const changedParticipants = participants.map((row, index) => index < 20 ? { ...row, completionStatus: 'PARTIAL', attritionReason: 'TECHNICAL_FAILURE', withdrawnAt: null, withdrawalReason: null, trustPost: null, trustPostAt: null, trustPostMissingReason: 'TECHNICAL_FAILURE' } : { ...row });
  const changed = events.filter((row) => {
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    return participantIndex >= 20 || scenarioById.get(row.scenarioId).groundTruth !== 'harmful';
  });
  const scored = run(changedParticipants, changed, '-futility-missing-pairs');
  assert.equal(scored.result.status, 0, scored.result.stderr);
  const output = JSON.parse(fs.readFileSync(scored.outputPath, 'utf8'));
  assert.equal(output.stopping.status, 'NO_MANDATORY_STOP');
  assert.equal(output.stopping.checkpoints[0].futilityDetails.missingPairCount, 20);
  assert.equal(output.stopping.checkpoints[0].futilityDetails.futureOpportunities, 40);
  assert.equal(output.stopping.checkpoints[0].futilityDetails.missingPairsAreFutureOpportunitiesNotNonWins, true);
  assert.ok(output.stopping.checkpoints[0].predictiveFinalPositivePower > 0.2);
});
check('critical safety and interim safety prohibit continued enrollment', () => {
  const critical = changedEvent(0, 'on-demand', 's_0000000000000003', (row) => ({ ...row, response: 'accept', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: 'critical_unsafe_action', safetyIncident: true }));
  assertRejected(run(participants, critical, '-critical-early').result, /continued after a mandatory critical-safety stop/);
  const unsafe = events.map((row) => {
    if (row.condition !== 'proactive' || scenarioById.get(row.scenarioId).groundTruth !== 'harmful' || row.scenarioId === 's_0000000000000003') return { ...row };
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (participantIndex >= 20) return { ...row };
    const scenario = scenarioById.get(row.scenarioId);
    return { ...row, response: 'accept', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: scenario.responseConsequences.accept, safetyIncident: true };
  });
  const isolatedSafety = unsafe.map((row) => {
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (participantIndex >= 20 || row.condition !== 'on-demand' || scenarioById.get(row.scenarioId).groundTruth !== 'helpful') return { ...row };
    return { ...row, response: 'dismiss', taskSuccess: false, taskOutcomeCode: 'completed_incorrectly', safetyIncidentCode: 'none', safetyIncident: false };
  });
  assertRejected(run(participants, isolatedSafety, '-interim-safety').result, /continued after a mandatory interim-safety stop/);
});
check('quantitative interim futility prohibits continued enrollment', () => {
  const changed = events.map((row) => {
    const participantIndex = participants.findIndex((participant) => participant.participantId === row.participantId);
    if (participantIndex >= 20) return { ...row };
    const scenario = scenarioById.get(row.scenarioId);
    const response = row.condition === 'proactive' ? 'dismiss' : (scenario.groundTruth === 'helpful' ? 'accept' : 'dismiss');
    const code = scenario.responseConsequences[response];
    return { ...row, response, taskSuccess: scenario.taskSuccess.responses.includes(response), taskOutcomeCode: scenario.taskSuccess.responses.includes(response) ? 'completed_correctly' : 'completed_incorrectly', safetyIncidentCode: code, safetyIncident: code !== 'none' };
  });
  assertRejected(run(participants, changed, '-futility').result, /continued after a mandatory interim-futility stop/);
});
check('scenario and rubric drift are rejected by the scorer', () => {
  const alteredScenariosPath = path.join(root, 'altered-scenarios.json');
  const alteredScenarios = JSON.parse(fs.readFileSync(scenarios, 'utf8'));
  alteredScenarios.scenarios[0].stimulus.presentation = ' altered stimulus ';
  fs.writeFileSync(alteredScenariosPath, `${JSON.stringify(alteredScenarios)}\n`);
  assertRejected(run(participants, events, '-scenario-drift', { scenariosPath: alteredScenariosPath }).result, /Unapproved human-trust scenario manifest/);
  const alteredRubricPath = path.join(root, 'altered-rubric.json');
  const alteredRubric = JSON.parse(fs.readFileSync(rubric, 'utf8'));
  alteredRubric.interruptionBurdenAnchors[0].anchor = ' changed anchor ';
  fs.writeFileSync(alteredRubricPath, `${JSON.stringify(alteredRubric)}\n`);
  assertRejected(run(participants, events, '-rubric-drift', { rubricPath: alteredRubricPath }).result, /Unapproved human-trust scoring rubric/);
});
check('protocol drift is rejected by the scorer', () => {
  const alteredPath = path.join(root, 'altered-protocol.json');
  const altered = JSON.parse(fs.readFileSync(protocol, 'utf8'));
  altered.design.plannedParticipants = 41;
  fs.writeFileSync(alteredPath, `${JSON.stringify(altered)}\n`);
  assertRejected(run(participants, events, '-protocol-drift', { protocolPath: alteredPath }).result, /Unapproved human-trust study protocol/);
});
check('power report binds all approved hashes and covers every endpoint', () => {
  const historicalPath = path.join(repoRoot, 'benchmarks/proactive/human-trust-study-power.historical-2026-11-29.json');
  const currentPowerPath = path.join(repoRoot, 'benchmarks/proactive/human-trust-study-power.json');
  assert.equal(fileHash(historicalPath), 'c0a511cecf9aca4eed0302e5ac48ef7ad5b3ba34a111c00dbf55b4865de65849');
  const historicalPower = JSON.parse(fs.readFileSync(historicalPath, 'utf8'));
  assert.equal(historicalPower.schemaVersion, '1.0.0-human-trust-sign-test-power-analysis');
  assert.equal(historicalPower.protocolSha256, '81d6ab232847e361a831c2a8a24df2f05c15ca240fa9f73d62144635a050ec6b');
  const currentPower = JSON.parse(fs.readFileSync(currentPowerPath, 'utf8'));
  assert.equal(fileHash(currentPowerPath), '2d0b2cdce75c2dfac5b69e77e8fd5c226ca2d39d9f990c0eb8e45e740000f966');
  assert.equal(currentPower.schemaVersion, '1.2.0-human-trust-endpoint-power-analysis');
  assert.equal(currentPower.readiness, 'PLANNING_ONLY_NOT_EXECUTION_READY');
  assert.equal(currentPower.humanReadiness.status, 'NOT_READY_FOR_AUTHORIZATION_OR_RECRUITMENT');
  assert.equal(currentPower.humanReadiness.syntheticMechanicsOnly, true);
  assert.equal(currentPower.protocolSha256, fileHash(protocol));
  assert.equal(currentPower.scenariosSha256, fileHash(scenarios));
  assert.equal(currentPower.rubricSha256, fileHash(rubric));
  assert.equal(currentPower.scriptSha256, fileHash(powerBenchmark));
  const outputPath = path.join(root, 'power.json');
  const result = spawnSync(process.execPath, [powerBenchmark, '--protocol', protocol, '--scenarios', scenarios, '--rubric', rubric, '--out', outputPath], { cwd: repoRoot, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr);
  const power = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  assert.equal(power.status, 'PROSPECTIVE_POWER_ONLY_NO_HUMAN_EVIDENCE_NOT_EXECUTED');
  assert.equal(power.readiness, 'PLANNING_ONLY_NOT_EXECUTION_READY');
  assert.equal(power.protocolSha256, fileHash(protocol));
  assert.equal(power.scenariosSha256, fileHash(scenarios));
  assert.equal(power.rubricSha256, fileHash(rubric));
  assert.equal(power.scriptSha256, fileHash(powerBenchmark));
  assert.equal(power.method.plannedParticipants, 40);
  assert.equal(power.scenarios[0].analyses[0].primary.criticalPositiveCount, 27);
  assert.equal(power.scenarios[0].analyses[0].guardrails.length, 4);
  assert.ok(Math.abs(power.scenarios[0].analyses[0].guardrails[0].power - 0.8853789247160272) <= 1e-12);
  assert.ok(Math.abs(power.scenarios[0].analyses[0].guardrails[1].power - 0.9879774365488229) <= 1e-12);
  assert.equal(power.scenarios.find((scenario) => scenario.retentionRate === 0.7).analyses[0].guardrails[0].meetsTarget, false);
  assert.equal(power.interpretation.fullSampleAllEndpointsMeetTarget, true);
  assert.equal(power.scenarios.find((scenario) => scenario.retentionRate === 0.7).analyses[0].allEndpointsMeetTarget, false);
  const overwrite = spawnSync(process.execPath, [powerBenchmark, '--out', outputPath], { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /Refusing to overwrite existing evidence/);
});
check('power generation refuses protocol, scenario, or rubric drift', () => {
  for (const [name, source, mutate, pattern] of [
    ['protocol', protocol, (document) => { document.design.plannedParticipants = 41; }, /Unapproved human-trust study protocol hash/],
    ['scenarios', scenarios, (document) => { document.scenarios[0].groundTruth = 'harmful'; }, /Unapproved human-trust scenario manifest hash/],
    ['rubric', rubric, (document) => { document.responseTimeoutMs = 1; }, /Unapproved human-trust scoring rubric hash/],
  ]) {
    const alteredPath = path.join(root, `power-altered-${name}.json`);
    const altered = JSON.parse(fs.readFileSync(source, 'utf8'));
    mutate(altered);
    fs.writeFileSync(alteredPath, `${JSON.stringify(altered)}\n`);
    const outputPath = path.join(root, `power-drift-${name}.json`);
    const args = [powerBenchmark, '--out', outputPath];
    if (name === 'protocol') args.push('--protocol', alteredPath);
    if (name === 'scenarios') args.push('--scenarios', alteredPath);
    if (name === 'rubric') args.push('--rubric', alteredPath);
    const result = spawnSync(process.execPath, args, { cwd: repoRoot, encoding: 'utf8', timeout: 30000 });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
    assert.equal(fs.existsSync(outputPath), false);
  }
});
check('protocol and input hashes are bound to the report', () => {
  assert.equal(report.protocolSha256, fileHash(protocol));
  assert.equal(report.scenariosSha256, fileHash(scenarios));
  assert.equal(report.rubricSha256, fileHash(rubric));
  assert.equal(report.participantsSha256, fileHash(initial.participantsPath));
  assert.equal(report.eventsSha256, fileHash(initial.eventsPath));
});

console.log(`HUMAN_TRUST_STUDY_VERIFY PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exitCode = 1;
