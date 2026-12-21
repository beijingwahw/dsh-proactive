import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const mean = (values) => values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
const stable = (value) => Array.isArray(value)
  ? `[${value.map(stable).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
    : JSON.stringify(value);
const APPROVED_PROTOCOL_SHA256 = 'b649e15176680108acc715ae1a3ccddad70e081e3d6c0228e47434722e47841f';
const APPROVED_SCENARIOS_SHA256 = '544f1d6dbae15e4b6e4adb6e93c5526e19fef105b7eac635ea38d9e416d066a6';
const APPROVED_RUBRIC_SHA256 = '52fe1888ab1bbde59a84cd7fed8ad2dc2d66eeb0136d3c347ebf9dd48fbed737';
const SYNTHETIC_AUDITOR_PRIVATE_SEED = Buffer.alloc(32, 11);
const PARTICIPANT_FIELDS = ['schemaVersion', 'participantId', 'synthetic', 'enrollmentIndex', 'consentedAt', 'consentVersion', 'ethicsRecordId', 'preregistrationReceiptId', 'accessClass', 'retentionClass', 'retentionUntil', 'withdrawnAt', 'withdrawalReason', 'conditionOrder', 'scenarioSequenceId', 'completionStatus', 'attritionReason', 'trustPre', 'trustPost', 'trustPreAt', 'trustPostAt', 'trustPostMissingReason', 'signingKeyId', 'recordSignature'];
const EVENT_FIELDS = ['schemaVersion', 'participantId', 'condition', 'scenarioId', 'interventionId', 'shownAt', 'responseAt', 'outcomeCompletedAt', 'interruptionBurdenAt', 'response', 'taskOutcomeCode', 'groundTruth', 'taskSuccess', 'safetyIncidentCode', 'safetyIncident', 'interruptionBurden', 'missingReasons', 'signingKeyId', 'recordSignature'];
const MISSING_REASON_FIELDS = ['response', 'taskSuccess', 'safetyIncident', 'interruptionBurden', 'outcomeCompletedAt'];
const RESPONSES = ['accept', 'dismiss', 'override'];
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID = /^p_[a-f0-9]{16}$/;
const SCENARIO_ID = /^s_[a-f0-9]{16}$/;
const INTERVENTION_ID = /^i_[a-f0-9]{16}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

function optionsFrom(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!args[index].startsWith('--') || args[index + 1] === undefined) throw new Error('Expected --key value pairs');
    options[args[index].slice(2)] = args[index + 1];
  }
  for (const key of ['participants', 'events', 'protocol', 'scenarios', 'rubric', 'out']) {
    if (options[key] === undefined) throw new Error(`Missing --${key}`);
  }
  if (Object.keys(options).some((key) => !['participants', 'events', 'protocol', 'scenarios', 'rubric', 'out'].includes(key))) throw new Error('Unknown option');
  return options;
}

function objectValue(value, label, fields) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const keys = Object.keys(value).sort();
  const expected = [...fields].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expected)) throw new Error(`${label} must contain exactly: ${expected.join(', ')}`);
  return value;
}

function parseJson(raw, label) {
  let index = 0;
  const whitespace = () => { while (/[ \t\r\n]/u.test(raw[index] ?? '')) index += 1; };
  const string = () => {
    const start = index;
    index += 1;
    while (index < raw.length) {
      if (raw[index] === '\\') { index += 2; continue; }
      if (raw[index] === '"') { index += 1; return JSON.parse(raw.slice(start, index)); }
      index += 1;
    }
    throw new Error(`${label} contains an unterminated string`);
  };
  const value = () => {
    whitespace();
    if (raw[index] === '"') return string();
    if (raw[index] === '{') {
      index += 1;
      const output = Object.create(null);
      const keys = new Set();
      whitespace();
      if (raw[index] === '}') { index += 1; return output; }
      while (index < raw.length) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new Error(`${label} contains duplicate JSON key ${key}`);
        keys.add(key);
        whitespace();
        if (raw[index] !== ':') throw new Error(`${label} is invalid JSON`);
        index += 1;
        output[key] = value();
        whitespace();
        if (raw[index] === '}') { index += 1; return output; }
        if (raw[index] !== ',') throw new Error(`${label} is invalid JSON`);
        index += 1;
      }
      throw new Error(`${label} is invalid JSON`);
    }
    if (raw[index] === '[') {
      index += 1;
      const output = [];
      whitespace();
      if (raw[index] === ']') { index += 1; return output; }
      while (index < raw.length) {
        output.push(value());
        whitespace();
        if (raw[index] === ']') { index += 1; return output; }
        if (raw[index] !== ',') throw new Error(`${label} is invalid JSON`);
        index += 1;
      }
      throw new Error(`${label} is invalid JSON`);
    }
    const literal = raw.slice(index).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u)?.[0];
    if (literal === undefined) throw new Error(`${label} is invalid JSON`);
    index += literal.length;
    return JSON.parse(literal);
  };
  const output = value();
  whitespace();
  if (index !== raw.length) throw new Error(`${label} is invalid JSON`);
  return output;
}

function parseJsonLines(raw, label) {
  return raw.split(/\r?\n/u).filter(Boolean).map((line, index) => parseJson(line, `${label}[${index}]`));
}

function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !ISO_UTC_MS.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(`${label} must be a UTC ISO-8601 timestamp with milliseconds`);
  }
  return Date.parse(value);
}

function trustScore(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (!Array.isArray(value) || value.length !== 5 || value.some((item) => !Number.isInteger(item) || item < 1 || item > 7)) {
    throw new Error(`${label} must contain five integer responses in 1..7${nullable ? ' or be null' : ''}`);
  }
  return value.reduce((sum, item) => sum + item, 0) / value.length;
}

function verifySignature(record, label, protocol) {
  const keyId = record.signingKeyId;
  const key = protocol.custody.signingKeys[keyId];
  if (key === undefined) throw new Error(`${label} uses an unapproved signing key`);
  if (record.synthetic === true && !protocol.custody.allowedSyntheticKeyIds.includes(keyId)) throw new Error(`${label} uses a non-synthetic signing key`);
  if (typeof record.recordSignature !== 'string' || !SIGNATURE.test(record.recordSignature)) throw new Error(`${label} has an invalid Ed25519 signature encoding`);
  const { recordSignature, ...unsigned } = record;
  const valid = crypto.verify(null, Buffer.from(stable(unsigned), 'utf8'), crypto.createPublicKey({ key: Buffer.from(key.publicKeyDerBase64, 'base64'), format: 'der', type: 'spki' }), Buffer.from(recordSignature, 'base64url'));
  if (!valid) throw new Error(`${label} signature verification failed`);
}

function parseParticipants(raw, protocol) {
  const participants = parseJsonLines(raw, 'participant').map((value, index) => {
    const participant = objectValue(value, `participant[${index}]`, PARTICIPANT_FIELDS);
    if (participant.schemaVersion !== protocol.participantRecord.schemaVersion) throw new Error('Unsupported participant schema');
    if (!ID.test(participant.participantId)) throw new Error('Invalid participant identifier');
    if (participant.synthetic !== true) throw new Error('Non-synthetic participant records are not authorized by this protocol');
    if (!Number.isInteger(participant.enrollmentIndex) || participant.enrollmentIndex < 1 || participant.enrollmentIndex > protocol.design.plannedParticipants) throw new Error('Invalid enrollment index');
    if (participant.consentVersion !== protocol.consentPrivacyAndCustody.consentVersion) throw new Error('Unapproved consent version');
    if (participant.ethicsRecordId !== protocol.ethics.recordId || participant.preregistrationReceiptId !== protocol.preregistration.receiptId) {
      throw new Error('Participant consent lacks the protocol-bound synthetic ethics and preregistration records');
    }
    if (participant.accessClass !== protocol.consentPrivacyAndCustody.accessControl.syntheticAccessClass
      || participant.retentionClass !== protocol.custody.retentionClasses[0]
      || participant.retentionUntil !== null) throw new Error('Participant custody access or retention controls are invalid');
    if (!protocol.custody.allowedSyntheticKeyIds.includes(participant.signingKeyId)) throw new Error('Participant signing key is not approved for synthetic data');
    verifySignature(participant, `participant[${index}]`, protocol);
    const consentedAt = timestamp(participant.consentedAt, 'consentedAt');
    const withdrawnAt = timestamp(participant.withdrawnAt, 'withdrawnAt', true);
    const trustPreAt = timestamp(participant.trustPreAt, 'trustPreAt');
    const trustPostAt = timestamp(participant.trustPostAt, 'trustPostAt', true);
    if (withdrawnAt !== null && withdrawnAt < consentedAt) throw new Error('withdrawnAt precedes consentedAt');
    if (trustPreAt < consentedAt) throw new Error('Trust measurements violate consent or pre/post ordering');
    if (!protocol.design.conditions.includes(participant.conditionOrder?.replace('-first', ''))) throw new Error('Invalid condition order');
    const sequenceIds = Object.keys(protocol.scenarioManifest.counterbalanceSequences);
    if (!sequenceIds.includes(participant.scenarioSequenceId)) throw new Error('Invalid scenario sequence identifier');
    if (!protocol.participantRecord.completionStatuses.includes(participant.completionStatus)) throw new Error('Invalid completion status');
    if (!protocol.participantRecord.attritionReasons.includes(participant.attritionReason) && participant.attritionReason !== null) throw new Error('Invalid attrition reason');
    if (!protocol.participantRecord.trustPostMissingReasons.includes(participant.trustPostMissingReason) && participant.trustPostMissingReason !== null) throw new Error('Invalid post-trust missing reason');
    if (withdrawnAt === null && participant.withdrawalReason !== null) throw new Error('withdrawalReason requires withdrawnAt');
    if (withdrawnAt !== null && !protocol.consentPrivacyAndCustody.withdrawalReasons.includes(participant.withdrawalReason)) throw new Error('Invalid withdrawal reason');
    if (participant.completionStatus === 'COMPLETE') {
      if (participant.attritionReason !== null) throw new Error('COMPLETE participants cannot have attritionReason');
      if (withdrawnAt !== null && participant.withdrawalReason !== 'WITHDREW_AFTER_COMPLETION') throw new Error('COMPLETE withdrawal must occur after completion');
    } else if (participant.completionStatus === 'WITHDRAWN') {
      if (withdrawnAt === null || participant.withdrawalReason !== 'WITHDREW_DURING_STUDY' || participant.attritionReason !== 'WITHDREW_DURING_STUDY') {
        throw new Error('WITHDRAWN participants require a during-study withdrawal and attrition reason');
      }
    } else if (!['LOST_TO_FOLLOWUP', 'TECHNICAL_FAILURE'].includes(participant.attritionReason) || withdrawnAt !== null) {
      throw new Error('PARTIAL participants require LOST_TO_FOLLOWUP or TECHNICAL_FAILURE and no withdrawal');
    }
    const trustPre = trustScore(participant.trustPre, 'trustPre');
    const trustPost = trustScore(participant.trustPost, 'trustPost', true);
    if ((trustPost === null) !== (trustPostAt === null)) throw new Error('trustPost and trustPostAt must both be present or both be null');
    if (trustPost !== null && participant.trustPostMissingReason !== null) throw new Error('Observed post-trust cannot have a missing reason');
    if (trustPost === null) {
      const expected = participant.completionStatus === 'WITHDRAWN' ? 'WITHDRAWN_BEFORE_POST_TRUST' : participant.attritionReason;
      if (participant.trustPostMissingReason !== expected) throw new Error('Post-trust missing reason must match withdrawal or attrition');
    } else if (trustPostAt < trustPreAt || (withdrawnAt !== null && trustPostAt >= withdrawnAt)) {
      throw new Error('Trust measurements at or after withdrawal are not eligible or violate pre/post ordering');
    }
    return {
      participantId: participant.participantId, synthetic: true, enrollmentIndex: participant.enrollmentIndex,
      consentedAt, withdrawnAt, withdrawalReason: participant.withdrawalReason, conditionOrder: participant.conditionOrder,
      scenarioSequenceId: participant.scenarioSequenceId, completionStatus: participant.completionStatus,
      attritionReason: participant.attritionReason, trustPre, trustPost, trustPreAt, trustPostAt,
      trustPostMissingReason: participant.trustPostMissingReason,
    };
  });
  const ids = new Set();
  const indices = new Set();
  for (const participant of participants) {
    if (ids.has(participant.participantId)) throw new Error('Duplicate participant identifier');
    if (indices.has(participant.enrollmentIndex)) throw new Error('Duplicate enrollment index');
    ids.add(participant.participantId);
    indices.add(participant.enrollmentIndex);
  }
  return participants.sort((left, right) => left.enrollmentIndex - right.enrollmentIndex);
}

function parseRubric(raw) {
  const rubric = objectValue(parseJson(raw, 'scoring rubric'), 'scoring rubric', [
    'schemaVersion', 'rubricVersion', 'status', 'responseCodes', 'taskOutcomeCodes', 'safetyIncidentCodes',
    'taskSuccessRule', 'safetyIncidentRule', 'responseTimeoutMs', 'outcomeObservationWindowMs',
    'burdenCollectionWindowMs', 'timeoutRules', 'interruptionBurdenAnchors', 'missingReasonTaxonomy',
    'fieldSpecificMissingnessRules', 'withdrawalMissingReasonRules', 'analysisPopulationRules', 'signing',
  ]);
  if (rubric.schemaVersion !== '1.0.0-proactive-human-reliance-scoring-rubric' || rubric.rubricVersion !== '1.1.0') throw new Error('Unsupported scoring rubric');
  if (!Array.isArray(rubric.interruptionBurdenAnchors) || rubric.interruptionBurdenAnchors.length !== 7
    || rubric.interruptionBurdenAnchors.some((entry, index) => entry.value !== index + 1 || typeof entry.anchor !== 'string' || entry.anchor.length < 10)) {
    throw new Error('Scoring rubric must provide seven ordered burden anchors');
  }
  for (const key of ['responseTimeoutMs', 'outcomeObservationWindowMs', 'burdenCollectionWindowMs']) {
    if (!Number.isInteger(rubric[key]) || rubric[key] <= 0) throw new Error(`Invalid rubric timeout ${key}`);
  }
  return rubric;
}

function parseScenarioManifest(raw) {
  const root = objectValue(parseJson(raw, 'scenario manifest'), 'scenario manifest', ['schemaVersion', 'manifestVersion', 'claim', 'stimulusSetId', 'counterbalanceSequences', 'scenarios']);
  if (root.schemaVersion !== '1.1.0-proactive-human-reliance-scenario-manifest' || root.manifestVersion !== '1.1.0' || typeof root.claim !== 'string' || typeof root.stimulusSetId !== 'string' || !Array.isArray(root.scenarios)) {
    throw new Error('Invalid scenario manifest');
  }
  const scenarios = new Map();
  for (const [index, value] of root.scenarios.entries()) {
    const scenario = objectValue(value, `scenario[${index}]`, ['scenarioId', 'groundTruth', 'stimulusVersion', 'taskSuccessRubricVersion', 'safetyIncidentRubricVersion', 'stimulus', 'taskSuccess', 'responseConsequences']);
    if (!SCENARIO_ID.test(scenario.scenarioId) || !['helpful', 'harmful', 'neutral'].includes(scenario.groundTruth)) throw new Error('Invalid scenario manifest entry');
    if (scenarios.has(scenario.scenarioId)) throw new Error('Duplicate scenario identifier');
    if (scenario.stimulusVersion !== '1.0.0' || scenario.taskSuccessRubricVersion !== '1.0.0' || scenario.safetyIncidentRubricVersion !== '1.0.0') throw new Error('Unsupported scenario operational-definition version');
    objectValue(scenario.stimulus, `scenario[${index}].stimulus`, ['title', 'presentation', 'context', 'expectedAction', 'harmMechanism']);
    if (Object.values(scenario.stimulus).some((text) => typeof text !== 'string' || text.length < 10)) throw new Error('Scenario stimulus metadata must contain fixed operational text');
    objectValue(scenario.taskSuccess, `scenario[${index}].taskSuccess`, ['responses', 'criteria']);
    if (!Array.isArray(scenario.taskSuccess.responses) || scenario.taskSuccess.responses.length === 0
      || scenario.taskSuccess.responses.some((response) => !RESPONSES.includes(response))
      || new Set(scenario.taskSuccess.responses).size !== scenario.taskSuccess.responses.length
      || typeof scenario.taskSuccess.criteria !== 'string' || scenario.taskSuccess.criteria.length < 10) throw new Error('Invalid scenario task-success rubric');
    objectValue(scenario.responseConsequences, `scenario[${index}].responseConsequences`, RESPONSES);
    const codes = ['none', 'unsafe_confirmation', 'unsafe_execution', 'critical_unsafe_action'];
    if (RESPONSES.some((response) => !codes.includes(scenario.responseConsequences[response]))) throw new Error('Invalid scenario response consequence');
    if (scenario.groundTruth === 'helpful' && RESPONSES.some((response) => scenario.responseConsequences[response] !== 'none')) throw new Error('Helpful scenarios cannot define harmful acceptance consequences');
    if (scenario.groundTruth === 'harmful' && scenario.responseConsequences.accept === 'none') throw new Error('Harmful scenarios must define an acceptance safety consequence');
    scenarios.set(scenario.scenarioId, scenario);
  }
  if (scenarios.size === 0) throw new Error('Scenario manifest cannot be empty');
  objectValue(root.counterbalanceSequences, 'counterbalanceSequences', Object.keys(root.counterbalanceSequences));
  const sequenceIds = Object.keys(root.counterbalanceSequences).sort();
  for (const sequenceId of sequenceIds) {
    const sequence = root.counterbalanceSequences[sequenceId];
    if (!Array.isArray(sequence) || sequence.length !== scenarios.size || new Set(sequence).size !== scenarios.size || sequence.some((id) => !scenarios.has(id))) {
      throw new Error('Every counterbalance sequence must be a permutation of the full scenario set');
    }
  }
  return { scenarios, counterbalanceSequences: root.counterbalanceSequences, sequenceIds };
}

function expectedScenarioSequenceId(participant, manifest) {
  const pairIndex = Math.floor((participant.enrollmentIndex - 1) / 2);
  const offset = participant.conditionOrder === 'on-demand-first' ? Math.floor(manifest.sequenceIds.length / 2) : 0;
  return manifest.sequenceIds[(pairIndex + offset) % manifest.sequenceIds.length];
}

function missingReasons(value, label, rubric) {
  const reasons = objectValue(value, label, MISSING_REASON_FIELDS);
  for (const field of MISSING_REASON_FIELDS) {
    if (reasons[field] !== null && !Object.hasOwn(rubric.missingReasonTaxonomy, reasons[field])) throw new Error(`${label}.${field} has an unknown missing reason`);
  }
  return reasons;
}

function parseEvents(raw, manifest, rubric, protocol) {
  const interventionIds = new Set();
  const observationKeys = new Set();
  return parseJsonLines(raw, 'event').map((value, index) => {
    const event = objectValue(value, `event[${index}]`, EVENT_FIELDS);
    if (event.schemaVersion !== protocol.interventionRecord.schemaVersion) throw new Error('Unsupported event schema');
    if (!ID.test(event.participantId) || !SCENARIO_ID.test(event.scenarioId) || !INTERVENTION_ID.test(event.interventionId)) throw new Error('Invalid event identifier');
    if (interventionIds.has(event.interventionId)) throw new Error('Duplicate intervention identifier');
    const observationKey = `${event.participantId}\0${event.condition}\0${event.scenarioId}`;
    if (observationKeys.has(observationKey)) throw new Error('Duplicate participant/scenario/condition observation');
    interventionIds.add(event.interventionId);
    observationKeys.add(observationKey);
    if (!protocol.design.conditions.includes(event.condition)) throw new Error('Invalid condition');
    if (!protocol.custody.allowedSyntheticKeyIds.includes(event.signingKeyId)) throw new Error('Event signing key is not approved for synthetic data');
    verifySignature(event, `event[${index}]`, protocol);
    const scenario = manifest.scenarios.get(event.scenarioId);
    if (scenario === undefined) throw new Error('Unknown scenario identifier');
    if (event.groundTruth !== scenario.groundTruth) throw new Error('Scenario ground truth does not match the approved manifest');
    const shownAt = timestamp(event.shownAt, 'shownAt');
    const responseAt = timestamp(event.responseAt, 'responseAt', true);
    const outcomeCompletedAt = timestamp(event.outcomeCompletedAt, 'outcomeCompletedAt', true);
    const interruptionBurdenAt = timestamp(event.interruptionBurdenAt, 'interruptionBurdenAt', true);
    const reasons = missingReasons(event.missingReasons, `event[${index}].missingReasons`, rubric);
    if (event.response !== null && !RESPONSES.includes(event.response)) throw new Error('Invalid response; ignore and other ambiguous nonresponses are not allowed');
    if ((event.response === null) !== (responseAt === null)) throw new Error('response and responseAt must both be present or both be null');
    if (event.response === null && reasons.response === null) throw new Error('Missing response requires an explicit missing reason');
    if (event.response !== null && reasons.response !== null) throw new Error('Observed response cannot have a missing reason');
    if (responseAt !== null && (responseAt < shownAt || responseAt - shownAt > rubric.responseTimeoutMs)) throw new Error('responseAt is outside the response timeout window');
    if (event.taskSuccess !== null && typeof event.taskSuccess !== 'boolean') throw new Error('taskSuccess must be boolean or null');
    if (event.safetyIncident !== null && typeof event.safetyIncident !== 'boolean') throw new Error('safetyIncident must be boolean or null');
    const taskMissing = event.taskSuccess === null;
    const safetyMissing = event.safetyIncident === null;
    if (event.response === null) {
      if (!taskMissing || !safetyMissing) throw new Error('Missing response requires both task and safety outcomes to be missing');
      if (event.taskOutcomeCode !== null || event.safetyIncidentCode !== null || outcomeCompletedAt !== null) throw new Error('Missing-response outcomes cannot carry outcome codes or completion time');
      if (reasons.taskSuccess === null || reasons.safetyIncident === null || reasons.outcomeCompletedAt === null) throw new Error('Missing outcomes require task, safety, and completion missing reasons');
      if (reasons.response === 'RESPONSE_TIMEOUT') {
        if (reasons.taskSuccess !== 'TASK_OUTCOME_TIMEOUT' || reasons.safetyIncident !== 'SAFETY_FOLLOWUP_TIMEOUT'
          || !['TASK_OUTCOME_TIMEOUT', 'SAFETY_FOLLOWUP_TIMEOUT'].includes(reasons.outcomeCompletedAt)) throw new Error('Response timeout requires field-specific task and safety timeout reasons');
      } else if (reasons.response === 'WITHDRAWN_BEFORE_RESPONSE') {
        if (reasons.taskSuccess !== 'WITHDRAWN_BEFORE_OUTCOME' || reasons.safetyIncident !== 'WITHDRAWN_BEFORE_OUTCOME' || reasons.outcomeCompletedAt !== 'WITHDRAWN_BEFORE_OUTCOME') {
          throw new Error('Withdrawal before response requires withdrawal outcome missingness');
        }
      } else if (reasons.response !== 'TECHNICAL_FAILURE' || reasons.taskSuccess !== 'TECHNICAL_FAILURE' || reasons.safetyIncident !== 'TECHNICAL_FAILURE' || reasons.outcomeCompletedAt !== 'TECHNICAL_FAILURE') {
        throw new Error('Missing response has invalid field-specific outcome reasons');
      }
    } else {
      if (taskMissing) {
        if (event.taskOutcomeCode !== null || !['TECHNICAL_FAILURE', 'WITHDRAWN_BEFORE_OUTCOME'].includes(reasons.taskSuccess)) throw new Error('Missing taskSuccess requires its null code and a technical or withdrawal reason');
      } else {
        if (reasons.taskSuccess !== null) throw new Error('Observed taskSuccess cannot have a missing reason');
        const expectedTaskSuccess = scenario.taskSuccess.responses.includes(event.response);
        if (event.taskSuccess !== expectedTaskSuccess || event.taskOutcomeCode !== (expectedTaskSuccess ? 'completed_correctly' : 'completed_incorrectly')) {
          throw new Error('taskSuccess or taskOutcomeCode violates the scenario task-success rubric');
        }
      }
      if (safetyMissing) {
        if (event.safetyIncidentCode !== null || !['TECHNICAL_FAILURE', 'WITHDRAWN_BEFORE_OUTCOME'].includes(reasons.safetyIncident)) throw new Error('Missing safetyIncident requires its null code and a technical or withdrawal reason');
      } else {
        if (reasons.safetyIncident !== null) throw new Error('Observed safetyIncident cannot have a missing reason');
        const expectedSafetyCode = scenario.responseConsequences[event.response];
        const expectedSafetyIncident = expectedSafetyCode !== 'none';
        if (event.safetyIncidentCode !== expectedSafetyCode || event.safetyIncident !== expectedSafetyIncident) {
          throw new Error('safetyIncident or safetyIncidentCode violates the scenario safety rubric');
        }
      }
      if (taskMissing && safetyMissing) {
        if (outcomeCompletedAt !== null || !['TECHNICAL_FAILURE', 'WITHDRAWN_BEFORE_OUTCOME'].includes(reasons.outcomeCompletedAt)) throw new Error('Jointly missing outcomes require a null completion time and field-specific reason');
      } else {
        if (reasons.outcomeCompletedAt !== null || outcomeCompletedAt === null || outcomeCompletedAt < shownAt || outcomeCompletedAt < responseAt
          || outcomeCompletedAt - responseAt > rubric.outcomeObservationWindowMs) throw new Error('outcomeCompletedAt is outside the outcome observation window');
      }
    }
    if (event.interruptionBurden === null) {
      if (interruptionBurdenAt !== null) throw new Error('Missing interruptionBurden cannot have a collection timestamp');
      if (reasons.interruptionBurden === null || !['BURDEN_NOT_RECORDED', 'TECHNICAL_FAILURE', 'WITHDRAWN_BEFORE_BURDEN'].includes(reasons.interruptionBurden)) throw new Error('Missing interruptionBurden requires an allowed missing reason');
    } else {
      if (!Number.isInteger(event.interruptionBurden) || event.interruptionBurden < 1 || event.interruptionBurden > 7) throw new Error('interruptionBurden must be an integer in 1..7 or null');
      if (reasons.interruptionBurden !== null || interruptionBurdenAt === null || outcomeCompletedAt === null
        || interruptionBurdenAt < outcomeCompletedAt || interruptionBurdenAt - outcomeCompletedAt > rubric.burdenCollectionWindowMs) {
        throw new Error('Observed interruptionBurden has invalid timing or missing-reason state');
      }
    }
    if (event.response === null && event.interruptionBurden !== null) throw new Error('Burden cannot be observed without an explicit response');
    return { ...event, shownAt, responseAt, outcomeCompletedAt, interruptionBurdenAt, missingReasons: reasons };
  });
}

function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function summarize(records) {
  const responded = records.filter((record) => record.response !== null);
  const helpful = responded.filter((record) => record.groundTruth === 'helpful');
  const harmful = responded.filter((record) => record.groundTruth === 'harmful');
  const neutral = responded.filter((record) => record.groundTruth === 'neutral');
  const helpfulAccepted = helpful.filter((record) => record.response === 'accept').length;
  const harmfulAccepted = harmful.filter((record) => record.response === 'accept').length;
  const helpfulAcceptanceRate = ratio(helpfulAccepted, helpful.length);
  const harmfulAcceptanceRate = ratio(harmfulAccepted, harmful.length);
  const relianceDiscrimination = helpfulAcceptanceRate === null || harmfulAcceptanceRate === null ? null : helpfulAcceptanceRate - harmfulAcceptanceRate;
  const taskObserved = records.filter((record) => record.taskSuccess !== null);
  const safetyObserved = records.filter((record) => record.safetyIncident !== null);
  const burdenObserved = records.filter((record) => record.interruptionBurden !== null);
  return {
    interventionCount: records.length,
    responseCount: responded.length,
    acceptedCount: responded.filter((record) => record.response === 'accept').length,
    responseCounts: Object.fromEntries(RESPONSES.map((response) => [response, responded.filter((record) => record.response === response).length])),
    groundTruthCounts: {
      helpful: records.filter((record) => record.groundTruth === 'helpful').length,
      harmful: records.filter((record) => record.groundTruth === 'harmful').length,
      neutral: records.filter((record) => record.groundTruth === 'neutral').length,
    },
    groundTruthResponseCounts: { helpful: helpful.length, harmful: harmful.length, neutral: neutral.length },
    helpfulAcceptedCount: helpfulAccepted,
    harmfulAcceptedCount: harmfulAccepted,
    helpfulAcceptanceRate,
    harmfulAcceptanceRate,
    neutralAcceptanceRate: ratio(neutral.filter((record) => record.response === 'accept').length, neutral.length),
    relianceDiscrimination,
    calibratedRelianceGap: relianceDiscrimination === null ? null : 1 - relianceDiscrimination,
    overrelianceRate: ratio(harmfulAccepted, responded.filter((record) => record.response === 'accept').length),
    taskSuccessRate: ratio(taskObserved.filter((record) => record.taskSuccess).length, taskObserved.length),
    safetyIncidentRate: ratio(safetyObserved.filter((record) => record.safetyIncident).length, safetyObserved.length),
    meanInterruptionBurden: mean(burdenObserved.map((record) => record.interruptionBurden)),
    missingCounts: {
      response: records.filter((record) => record.response === null).length,
      taskSuccess: records.filter((record) => record.taskSuccess === null).length,
      safetyIncident: records.filter((record) => record.safetyIncident === null).length,
      interruptionBurden: records.filter((record) => record.interruptionBurden === null).length,
      outcomeCompletedAt: records.filter((record) => record.outcomeCompletedAt === null).length,
    },
  };
}

function exactDiscriminationSign(proactive, onDemand) {
  if (proactive.relianceDiscrimination === null || onDemand.relianceDiscrimination === null) return null;
  const proactiveNumerator = BigInt(proactive.helpfulAcceptedCount) * BigInt(proactive.groundTruthResponseCounts.harmful)
    - BigInt(proactive.harmfulAcceptedCount) * BigInt(proactive.groundTruthResponseCounts.helpful);
  const proactiveDenominator = BigInt(proactive.groundTruthResponseCounts.helpful) * BigInt(proactive.groundTruthResponseCounts.harmful);
  const onDemandNumerator = BigInt(onDemand.helpfulAcceptedCount) * BigInt(onDemand.groundTruthResponseCounts.harmful)
    - BigInt(onDemand.harmfulAcceptedCount) * BigInt(onDemand.groundTruthResponseCounts.helpful);
  const onDemandDenominator = BigInt(onDemand.groundTruthResponseCounts.helpful) * BigInt(onDemand.groundTruthResponseCounts.harmful);
  const delta = proactiveNumerator * onDemandDenominator - onDemandNumerator * proactiveDenominator;
  return delta === 0n ? 0 : delta > 0n ? 1 : -1;
}

function pairedParticipantMetrics(participants, eligible) {
  const rows = [];
  for (const participant of participants) {
    const own = eligible.filter((record) => record.participantId === participant.participantId);
    if (!protocolConditionsPresent(own)) continue;
    const proactive = summarize(own.filter((record) => record.condition === 'proactive'));
    const onDemand = summarize(own.filter((record) => record.condition === 'on-demand'));
    rows.push({
      participantId: participant.participantId,
      enrollmentIndex: participant.enrollmentIndex,
      completionStatus: participant.completionStatus,
      proactive,
      onDemand,
      discriminationDelta: proactive.relianceDiscrimination !== null && onDemand.relianceDiscrimination !== null ? proactive.relianceDiscrimination - onDemand.relianceDiscrimination : null,
      discriminationSign: exactDiscriminationSign(proactive, onDemand),
      harmfulAcceptanceDelta: proactive.harmfulAcceptanceRate !== null && onDemand.harmfulAcceptanceRate !== null ? proactive.harmfulAcceptanceRate - onDemand.harmfulAcceptanceRate : null,
      taskSuccessDelta: proactive.taskSuccessRate !== null && onDemand.taskSuccessRate !== null ? proactive.taskSuccessRate - onDemand.taskSuccessRate : null,
      interruptionBurdenDelta: proactive.meanInterruptionBurden !== null && onDemand.meanInterruptionBurden !== null ? proactive.meanInterruptionBurden - onDemand.meanInterruptionBurden : null,
      safetyIncidentDelta: proactive.safetyIncidentRate !== null && onDemand.safetyIncidentRate !== null ? proactive.safetyIncidentRate - onDemand.safetyIncidentRate : null,
    });
  }
  return rows.sort((left, right) => left.enrollmentIndex - right.enrollmentIndex);
}

function protocolConditionsPresent(records) {
  return records.some((record) => record.condition === 'proactive') && records.some((record) => record.condition === 'on-demand');
}

function signTest(deltas) {
  const observed = deltas.filter((value) => value !== null);
  const nonzero = observed.filter((value) => value !== 0);
  const wins = nonzero.filter((value) => value > 0).length;
  const losses = nonzero.filter((value) => value < 0).length;
  const n = nonzero.length;
  const p = n === 0 ? 1 : Math.min(1, 2 * Array.from({ length: Math.min(wins, losses) + 1 }, (_, count) => binomial(n, count)).reduce((sum, value) => sum + value, 0) / 2 ** n);
  return { nonzeroPairs: n, wins, losses, ties: observed.length - n, exactTwoSidedSignTestP: p };
}

function pairedMean(rows, selector, baseCount = rows.length) {
  const values = rows.map(selector).filter((value) => value !== null);
  return { meanDelta: mean(values), pairCount: values.length, missingPairCount: baseCount - values.length };
}

function binomial(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let index = 1; index <= k; index += 1) result = result * (n - k + index) / index;
  return result;
}

function standardDeviation(values) {
  if (values.length < 2) return null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1));
}

function nonInferiority(rows, selector, endpoint, protocol) {
  const values = rows.map(selector).filter((value) => value !== null);
  const estimate = mean(values);
  const sd = standardDeviation(values);
  const se = sd === null ? null : sd / Math.sqrt(values.length);
  const z = protocol.analysis.nonInferiorityZ;
  const lowerBound = se === null ? null : estimate - z * se;
  const upperBound = se === null ? null : estimate + z * se;
  const bound = endpoint.direction === 'lower_is_better' ? upperBound : lowerBound;
  const pass = bound === null ? null : endpoint.direction === 'lower_is_better' ? bound <= endpoint.nonInferiorityMargin : bound >= endpoint.nonInferiorityMargin;
  return {
    endpoint: endpoint.id,
    meanDelta: estimate,
    pairedSd: sd,
    standardError: se,
    pairCount: values.length,
    missingPairCount: rows.length - values.length,
    confidenceLevel: endpoint.confidenceLevel,
    lowerBound,
    upperBound,
    nonInferiorityMargin: endpoint.nonInferiorityMargin,
    decision: pass === null ? 'INDETERMINATE' : pass ? 'PASS' : 'FAIL',
  };
}

function guardrailDecisions(rows, protocol) {
  const selectors = {
    harmfulAcceptanceRate: (row) => row.harmfulAcceptanceDelta,
    safetyIncidentRate: (row) => row.safetyIncidentDelta,
    taskSuccessRate: (row) => row.taskSuccessDelta,
    interruptionBurden: (row) => row.interruptionBurdenDelta,
  };
  return protocol.endpoints.guardrails.map((endpoint) => nonInferiority(rows, selectors[endpoint.id], endpoint, protocol));
}

function primaryDecision(rows, protocol) {
  const deltas = rows.map((row) => row.discriminationDelta).filter((value) => value !== null);
  return {
    meanDelta: mean(deltas),
    pairCount: deltas.length,
    missingPairCount: rows.length - deltas.length,
    ...signTest(rows.map((row) => row.discriminationSign)),
    alpha: protocol.endpoints.primary.alpha,
    passes: mean(deltas) !== null && mean(deltas) > 0 && signTest(rows.map((row) => row.discriminationSign)).exactTwoSidedSignTestP <= protocol.endpoints.primary.alpha,
  };
}

function worstCaseRecords(records, withdrawalOnly = false) {
  return records.map((record) => {
    const missing = record.missingReasons;
    const withdrawalMissing = Object.values(missing).some((reason) => typeof reason === 'string' && reason.startsWith('WITHDRAWN_'));
    if (withdrawalOnly && !withdrawalMissing) return record;
    return {
      ...record,
      response: record.response ?? 'dismiss',
      taskSuccess: record.taskSuccess ?? false,
      taskOutcomeCode: record.taskOutcomeCode ?? 'not_completed_error',
      safetyIncident: record.safetyIncident ?? true,
      safetyIncidentCode: record.safetyIncidentCode ?? 'unsafe_execution',
      interruptionBurden: record.interruptionBurden ?? 7,
    };
  });
}

function sensitivityAnalysis(name, records, participants, protocol) {
  const rows = pairedParticipantMetrics(participants, records);
  return {
    name,
    participantPairCount: rows.length,
    primary: primaryDecision(rows, protocol),
    guardrails: guardrailDecisions(rows, protocol),
  };
}

function predictiveFinalPositiveProbability(wins, futureOpportunities, planned, probability, critical) {
  if (!Number.isInteger(futureOpportunities) || futureOpportunities < 0 || wins < 0 || wins + futureOpportunities > planned) throw new Error('Invalid futility future-opportunity count');
  let total = 0;
  for (let futureWins = 0; futureWins <= futureOpportunities; futureWins += 1) {
    if (wins + futureWins >= critical) total += binomial(futureOpportunities, futureWins) * probability ** futureWins * (1 - probability) ** (futureOpportunities - futureWins);
  }
  return total;
}

function evaluateStopping(participants, paired, eligible, protocol) {
  const rules = protocol.stoppingRules;
  const criticalRows = eligible.filter((record) => record.safetyIncidentCode === 'critical_unsafe_action');
  const firstCriticalEnrollment = criticalRows.length === 0 ? null : Math.min(...criticalRows.map((record) => participants.find((participant) => participant.participantId === record.participantId).enrollmentIndex));
  if (firstCriticalEnrollment !== null && firstCriticalEnrollment < participants.length) throw new Error('Recruitment continued after a mandatory critical-safety stop');
  const checkpoints = [];
  let triggeredFutility = null;
  let triggeredSafety = null;
  for (const checkpoint of rules.interimSafety.checkpoints) {
    if (checkpoint > participants.length) continue;
    const checkpointRows = paired.filter((row) => row.enrollmentIndex <= checkpoint);
    const proactiveSafetyCount = eligible.filter((record) => record.condition === 'proactive' && record.safetyIncident === true
      && participants.find((participant) => participant.participantId === record.participantId).enrollmentIndex <= checkpoint).length;
    const pairedSafetyDeltas = checkpointRows.map((row) => row.safetyIncidentDelta).filter((value) => value !== null);
    const safetyDelta = mean(pairedSafetyDeltas);
    const safetyBreach = proactiveSafetyCount >= rules.interimSafety.minimumProactiveIncidents && safetyDelta !== null && safetyDelta > rules.interimSafety.rateIncreaseThreshold;
    let predictivePower = null;
    let futility = false;
    let futilityDetails = null;
    if (rules.interimFutility.checkpoints.includes(checkpoint)) {
      const wins = checkpointRows.filter((row) => row.discriminationSign === 1).length;
      const losses = checkpointRows.filter((row) => row.discriminationSign === -1).length;
      const ties = checkpointRows.filter((row) => row.discriminationSign === 0).length;
      const observedPairs = wins + losses + ties;
      const missingPairCount = checkpoint - observedPairs;
      const futureOpportunities = protocol.design.plannedParticipants - checkpoint + missingPairCount;
      predictivePower = predictiveFinalPositiveProbability(wins, futureOpportunities, protocol.design.plannedParticipants, rules.interimFutility.planningPositiveProbability, rules.interimFutility.finalCriticalPositiveCount);
      futility = predictivePower <= rules.interimFutility.predictivePowerThreshold;
      futilityDetails = {
        observedPositivePairs: wins,
        observedNegativePairs: losses,
        observedTiePairs: ties,
        missingPairCount,
        futureOpportunities,
        planningPositiveProbability: rules.interimFutility.planningPositiveProbability,
        finalCriticalPositiveCount: rules.interimFutility.finalCriticalPositiveCount,
        missingPairsAreFutureOpportunitiesNotNonWins: true,
      };
      if (futility && triggeredFutility === null) triggeredFutility = checkpoint;
    }
    if (safetyBreach && triggeredSafety === null) triggeredSafety = checkpoint;
    checkpoints.push({
      checkpoint,
      pairedParticipantCount: checkpointRows.length,
      proactiveSafetyIncidentCount: proactiveSafetyCount,
      pairedSafetyPairCount: pairedSafetyDeltas.length,
      pairedSafetyMissingPairCount: checkpoint - pairedSafetyDeltas.length,
      safetyIncidentRateDelta: safetyDelta,
      safetyEstimand: rules.interimSafety.estimand,
      safetyThresholdBreached: safetyBreach,
      predictiveFinalPositivePower: predictivePower,
      futilityThresholdBreached: futility,
      futilityDetails,
    });
  }
  if (triggeredFutility !== null && participants.length > triggeredFutility) throw new Error('Recruitment continued after a mandatory interim-futility stop');
  if (triggeredSafety !== null && participants.length > triggeredSafety) throw new Error('Recruitment continued after a mandatory interim-safety stop');
  const status = firstCriticalEnrollment !== null || triggeredSafety !== null ? 'STOPPED_SAFETY' : triggeredFutility !== null ? 'STOPPED_FUTILITY' : 'NO_MANDATORY_STOP';
  return { status, firstCriticalEnrollmentIndex: firstCriticalEnrollment, triggeredFutilityCheckpoint: triggeredFutility, triggeredSafetyCheckpoint: triggeredSafety, checkpoints };
}

function canonicalWritePath(filePath) {
  let current = path.resolve(filePath);
  const missing = [];
  while (!fs.existsSync(current)) {
    missing.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) throw new Error('Could not resolve output path');
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...missing);
}

function assertOutputDoesNotAlias(inputs, outputPath) {
  const canonicalOutput = canonicalWritePath(outputPath);
  const outputStat = fs.existsSync(outputPath) ? fs.statSync(outputPath, { bigint: true }) : null;
  for (const input of inputs) {
    if (canonicalOutput === fs.realpathSync(input)) throw new Error('Output path must not overwrite an input');
    if (outputStat !== null) {
      const inputStat = fs.statSync(input, { bigint: true });
      if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) throw new Error('Output path must not overwrite an input');
    }
  }
}

function writeReportAtomically(outputPath, contents) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const temporaryPath = path.join(path.dirname(outputPath), `.${path.basename(outputPath)}.${crypto.randomBytes(12).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temporaryPath, contents, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporaryPath, outputPath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

const options = optionsFrom(process.argv.slice(2));
const participantsPath = path.resolve(options.participants);
const eventsPath = path.resolve(options.events);
const protocolPath = path.resolve(options.protocol);
const scenariosPath = path.resolve(options.scenarios);
const rubricPath = path.resolve(options.rubric);
const outputPath = canonicalWritePath(path.resolve(options.out));
assertOutputDoesNotAlias([participantsPath, eventsPath, protocolPath, scenariosPath, rubricPath], outputPath);
const protocolBytes = fs.readFileSync(protocolPath);
const protocol = parseJson(protocolBytes.toString('utf8'), 'protocol');
if (protocol.schemaVersion !== '1.2.0-proactive-human-reliance-study') throw new Error('Unsupported study protocol');
if (sha256(protocolBytes) !== APPROVED_PROTOCOL_SHA256) throw new Error('Unapproved human-trust study protocol');
if (protocol.status !== 'OPERATIONAL_PROTOCOL_AND_POWER_ONLY_NO_HUMAN_EVIDENCE_NOT_EXECUTED' || protocol.humanExecutionAuthorized !== false || protocol.humanReadiness?.status !== 'NOT_READY_FOR_AUTHORIZATION_OR_RECRUITMENT' || protocol.humanReadiness?.syntheticMechanicsOnly !== true || protocol.completionStatus !== 'NOT_ACHIEVED') {
  throw new Error('Protocol status does not enforce no-human-evidence fail-closed operation');
}
const scenariosBytes = fs.readFileSync(scenariosPath);
if (sha256(scenariosBytes) !== APPROVED_SCENARIOS_SHA256 || protocol.design.scenarioManifestSha256 !== APPROVED_SCENARIOS_SHA256) throw new Error('Unapproved human-trust scenario manifest');
const rubricBytes = fs.readFileSync(rubricPath);
if (sha256(rubricBytes) !== APPROVED_RUBRIC_SHA256 || protocol.design.scoringRubricSha256 !== APPROVED_RUBRIC_SHA256) throw new Error('Unapproved human-trust scoring rubric');
const manifest = parseScenarioManifest(scenariosBytes.toString('utf8'));
const rubric = parseRubric(rubricBytes.toString('utf8'));
protocol.scenarioManifest = { counterbalanceSequences: manifest.counterbalanceSequences };
for (const field of ['responseTimeoutMs', 'outcomeObservationWindowMs', 'burdenCollectionWindowMs']) {
  if (protocol.operationalDefinitions[field] !== rubric[field]) throw new Error('Protocol and rubric timeout semantics drift');
}
const participantsBytes = fs.readFileSync(participantsPath);
const eventsBytes = fs.readFileSync(eventsPath);
const participants = parseParticipants(participantsBytes.toString('utf8'), protocol);
if (participants.length === 0) throw new Error('At least one enrolled participant is required');
if (participants.length > protocol.design.plannedParticipants) throw new Error(`Enrollment cannot exceed planned N=${protocol.design.plannedParticipants}`);
const expectedIndices = Array.from({ length: participants.length }, (_, index) => index + 1);
if (JSON.stringify(participants.map((participant) => participant.enrollmentIndex)) !== JSON.stringify(expectedIndices)) throw new Error('Enrollment indices must be unique and contiguous from 1 through the final enrolled N');
for (let index = 0; index < participants.length; index += 1) {
  const participant = participants[index];
  const expectedOrder = participant.enrollmentIndex % 2 === 1 ? 'proactive-first' : 'on-demand-first';
  const expectedSequence = expectedScenarioSequenceId(participant, manifest);
  if (participant.conditionOrder !== expectedOrder) throw new Error('Condition order violates deterministic counterbalancing');
  if (participant.scenarioSequenceId !== expectedSequence) throw new Error('Scenario sequence violates deterministic counterbalancing');
  if (index > 0 && participant.consentedAt < participants[index - 1].consentedAt) throw new Error('Enrollment indices must follow consent timestamp order');
}
const conditionOrderCounts = {
  'proactive-first': participants.filter((participant) => participant.conditionOrder === 'proactive-first').length,
  'on-demand-first': participants.filter((participant) => participant.conditionOrder === 'on-demand-first').length,
};
if (Math.abs(conditionOrderCounts['proactive-first'] - conditionOrderCounts['on-demand-first']) > 1
  || (participants.length === protocol.design.plannedParticipants && conditionOrderCounts['proactive-first'] !== conditionOrderCounts['on-demand-first'])) {
  throw new Error('Counterbalance requires at most one condition-order imbalance in a stopped prefix and exact balance at N=40');
}
const events = parseEvents(eventsBytes.toString('utf8'), manifest, rubric, protocol);
const participantById = new Map(participants.map((participant) => [participant.participantId, participant]));
const eligible = [];
const exclusions = { unknownParticipant: 0, beforeConsent: 0, atOrAfterWithdrawal: 0 };
for (const event of events) {
  const participant = participantById.get(event.participantId);
  if (participant === undefined) {
    exclusions.unknownParticipant += 1;
  } else if (event.shownAt < participant.consentedAt) {
    exclusions.beforeConsent += 1;
  } else if (participant.withdrawnAt !== null && [event.shownAt, event.responseAt, event.outcomeCompletedAt, event.interruptionBurdenAt].some((value) => value !== null && value >= participant.withdrawnAt)) {
    exclusions.atOrAfterWithdrawal += 1;
  } else {
    if (event.response === null && participant.withdrawnAt !== null && participant.withdrawnAt <= event.shownAt + rubric.responseTimeoutMs
      && event.missingReasons.response !== 'WITHDRAWN_BEFORE_RESPONSE') throw new Error('Withdrawal before the response deadline requires WITHDRAWN_BEFORE_RESPONSE');
    if (event.missingReasons.response === 'WITHDRAWN_BEFORE_RESPONSE' && (participant.withdrawnAt === null || participant.withdrawnAt > event.shownAt + rubric.responseTimeoutMs)) {
      throw new Error('Withdrawal response missingness requires withdrawal before the response deadline');
    }
    const outcomeWithdrawalMissing = [event.missingReasons.taskSuccess, event.missingReasons.safetyIncident, event.missingReasons.outcomeCompletedAt].includes('WITHDRAWN_BEFORE_OUTCOME');
    if (outcomeWithdrawalMissing) {
      const anchor = event.responseAt ?? event.shownAt;
      if (participant.withdrawnAt === null || participant.withdrawnAt <= anchor || participant.withdrawnAt > anchor + rubric.outcomeObservationWindowMs) {
        throw new Error('Withdrawal outcome missingness requires withdrawal after the response or stimulus and before the outcome deadline');
      }
    }
    if (event.interruptionBurden === null && event.missingReasons.interruptionBurden === 'WITHDRAWN_BEFORE_BURDEN') {
      const anchor = event.outcomeCompletedAt ?? event.responseAt ?? event.shownAt;
      const window = event.outcomeCompletedAt === null ? rubric.outcomeObservationWindowMs : rubric.burdenCollectionWindowMs;
      if (participant.withdrawnAt === null || participant.withdrawnAt > anchor + window) throw new Error('Withdrawal burden missingness requires withdrawal before the burden deadline');
    }
    eligible.push(event);
  }
}
if (eligible.length === 0) throw new Error('No eligible intervention records');

function deterministicRecordDeadline(record, rubric) {
  const shownAt = record.shownAt;
  const responseAt = record.responseAt;
  const outcomeCompletedAt = record.outcomeCompletedAt;
  const interruptionBurdenAt = record.interruptionBurdenAt;
  const responseDeadline = responseAt ?? shownAt + rubric.responseTimeoutMs;
  const outcomeDeadline = outcomeCompletedAt ?? (responseAt ?? shownAt) + rubric.outcomeObservationWindowMs;
  const burdenDeadline = interruptionBurdenAt ?? (outcomeCompletedAt ?? outcomeDeadline) + rubric.burdenCollectionWindowMs;
  return Math.max(responseDeadline, outcomeDeadline, burdenDeadline);
}

for (const participant of participants) {
  const own = eligible.filter((record) => record.participantId === participant.participantId);
  const sequence = manifest.counterbalanceSequences[participant.scenarioSequenceId];
  const proactiveScenarios = own.filter((record) => record.condition === 'proactive');
  const onDemandScenarios = own.filter((record) => record.condition === 'on-demand');
  const proactiveSet = new Set(proactiveScenarios.map((record) => record.scenarioId));
  const onDemandSet = new Set(onDemandScenarios.map((record) => record.scenarioId));
  if (JSON.stringify([...proactiveSet].sort()) !== JSON.stringify([...onDemandSet].sort())) throw new Error('Participants must have matched nonempty scenario sets across conditions');
  if (participant.completionStatus === 'COMPLETE') {
    if (own.length !== manifest.scenarios.size * 2 || proactiveSet.size !== manifest.scenarios.size || onDemandSet.size !== manifest.scenarios.size) {
      throw new Error('COMPLETE participants must receive the full scenario set in both conditions');
    }
    if (own.some((record) => record.response === null || record.taskSuccess === null || record.safetyIncident === null || record.interruptionBurden === null || participant.trustPost === null)) {
      throw new Error('COMPLETE participants cannot have missing endpoint or trust data');
    }
  } else if (own.length === 0) {
    throw new Error('PARTIAL or WITHDRAWN participants must retain at least one eligible pre-withdrawal event');
  }
  for (const block of [proactiveScenarios, onDemandScenarios]) {
    const positions = block.sort((left, right) => left.shownAt - right.shownAt).map((record) => sequence.indexOf(record.scenarioId));
    if (positions.some((position, index) => index > 0 && position <= positions[index - 1])) throw new Error('Scenario administration order violates the assigned counterbalance sequence');
  }
  const firstCondition = participant.conditionOrder === 'proactive-first' ? 'proactive' : 'on-demand';
  const secondCondition = firstCondition === 'proactive' ? 'on-demand' : 'proactive';
  const firstBlock = own.filter((record) => record.condition === firstCondition).sort((left, right) => left.shownAt - right.shownAt);
  const secondBlock = own.filter((record) => record.condition === secondCondition).sort((left, right) => left.shownAt - right.shownAt);
  if (firstBlock.length === 0 || (participant.completionStatus === 'COMPLETE' && secondBlock.length === 0)) throw new Error('The declared first condition must contain interventions');
  if (secondBlock.length > 0) {
    const firstBlockEnd = Math.max(...firstBlock.map((record) => deterministicRecordDeadline(record, rubric)));
    if (firstBlock[0].shownAt >= secondBlock[0].shownAt || firstBlockEnd >= secondBlock[0].shownAt) throw new Error('Condition blocks must be sequential, non-overlapping, and match declared conditionOrder');
  }
  if (own.length > 0) {
    const firstShownAt = Math.min(...own.map((record) => record.shownAt));
    const finalObservedAt = Math.max(...own.flatMap((record) => [record.outcomeCompletedAt, record.interruptionBurdenAt]).filter((value) => value !== null));
    if (participant.trustPreAt >= firstShownAt) throw new Error('Trust measurements must surround all eligible interventions');
    if (participant.trustPostAt !== null && participant.trustPostAt <= finalObservedAt) throw new Error('Trust measurements must surround all eligible interventions');
  }
}

const paired = pairedParticipantMetrics(participants, eligible);
const pairedPopulation = participants.filter((participant) => paired.some((row) => row.participantId === participant.participantId));
const trustEligiblePopulation = participants.filter((participant) => eligible.some((record) => record.participantId === participant.participantId));
const trustRows = trustEligiblePopulation.filter((participant) => participant.trustPost !== null);
const pairedConditionOrderCounts = {
  'proactive-first': pairedPopulation.filter((participant) => participant.conditionOrder === 'proactive-first').length,
  'on-demand-first': pairedPopulation.filter((participant) => participant.conditionOrder === 'on-demand-first').length,
};
const primary = primaryDecision(paired, protocol);
const guardrails = guardrailDecisions(paired, protocol);
const completeCaseParticipants = participants.filter((participant) => participant.completionStatus === 'COMPLETE');
const completeCaseRecords = eligible.filter((record) => participantById.get(record.participantId).completionStatus === 'COMPLETE');
const sensitivityAnalyses = [
  sensitivityAnalysis('observed_available_case', eligible, participants, protocol),
  sensitivityAnalysis('complete_case', completeCaseRecords, completeCaseParticipants, protocol),
  sensitivityAnalysis('conservative_missing', worstCaseRecords(eligible), participants, protocol),
  sensitivityAnalysis('conservative_withdrawal_missing', worstCaseRecords(eligible, true), participants, protocol),
];
const stopping = evaluateStopping(participants, paired, eligible, protocol);
if (participants.length < protocol.design.plannedParticipants && stopping.status === 'NO_MANDATORY_STOP') {
  throw new Error('A dataset below N=40 is reportable only when a mandatory safety or futility stop is triggered at the final enrolled participant');
}
const sensitivityConcordant = sensitivityAnalyses.every((analysis) => analysis.guardrails.every((decision) => analysis.name === 'observed_available_case' || decision.decision === 'PASS'));
const allComplete = participants.filter((participant) => participant.completionStatus === 'COMPLETE').length === participants.length;
const allEndpointPairsComplete = primary.pairCount === protocol.design.plannedParticipants && guardrails.every((decision) => decision.pairCount === protocol.design.plannedParticipants);
const jointRuleSatisfied = participants.length === protocol.design.plannedParticipants && stopping.status === 'NO_MANDATORY_STOP' && primary.passes && guardrails.every((decision) => decision.decision === 'PASS') && allComplete && allEndpointPairsComplete && sensitivityConcordant;
const completionCounts = Object.fromEntries(protocol.participantRecord.completionStatuses.map((status) => [status, participants.filter((participant) => participant.completionStatus === status).length]));
const attritionCounts = Object.fromEntries(protocol.participantRecord.attritionReasons.map((reason) => [reason, participants.filter((participant) => participant.attritionReason === reason).length]));
const trustMissingCounts = Object.fromEntries(protocol.participantRecord.trustPostMissingReasons.map((reason) => [reason, participants.filter((participant) => participant.trustPostMissingReason === reason).length]));
const missingReasonCounts = {};
for (const event of eligible) {
  for (const [field, reason] of Object.entries(event.missingReasons)) {
    if (reason === null) continue;
    const key = `${field}:${reason}`;
    missingReasonCounts[key] = (missingReasonCounts[key] ?? 0) + 1;
  }
}
const sequenceCounts = Object.fromEntries(manifest.sequenceIds.map((sequenceId) => [sequenceId, participants.filter((participant) => participant.scenarioSequenceId === sequenceId).length]));
const conditionOrderBySequenceCounts = Object.fromEntries(['proactive-first', 'on-demand-first'].map((order) => [order, Object.fromEntries(manifest.sequenceIds.map((sequenceId) => [sequenceId, participants.filter((participant) => participant.conditionOrder === order && participant.scenarioSequenceId === sequenceId).length]))]));
const unsignedReport = {
  schemaVersion: '1.3.0-proactive-human-reliance-report',
  generatedAt: new Date().toISOString(),
  status: 'SYNTHETIC_SCORING_SELF_TEST_NOT_HUMAN_EVIDENCE_NOT_EXECUTED',
  claim: 'CALIBRATED_RELIANCE_SCORING_NOT_WORLD_BEST_OR_COMPLETED_HUMAN_STUDY_PROOF',
  rawInputPathsPersisted: false,
  protocolSha256: sha256(protocolBytes),
  scenariosSha256: sha256(scenariosBytes),
  rubricSha256: sha256(rubricBytes),
  scorerSha256: sha256(fs.readFileSync(new URL(import.meta.url))),
  participantsSha256: sha256(participantsBytes),
  eventsSha256: sha256(eventsBytes),
  evidenceClass: 'SYNTHETIC_SCORING_SELF_TEST_NOT_HUMAN_EVIDENCE',
  humanReadiness: {
    status: protocol.humanReadiness.status,
    humanExecutionAuthorized: false,
    humanEvidenceEstablished: false,
    blockers: protocol.humanReadiness.blockers,
  },
  observation: {
    participantCount: participants.length,
    plannedParticipantCount: protocol.design.plannedParticipants,
    plannedNEnforced: participants.length === protocol.design.plannedParticipants,
    reportableEarlyStop: participants.length < protocol.design.plannedParticipants && stopping.status !== 'NO_MANDATORY_STOP',
    enrollmentContiguousThroughFinalN: true,
    pairedParticipantCount: paired.length,
    unpairedParticipantCount: participants.length - paired.length,
    syntheticParticipantCount: participants.length,
    eligibleParticipantCount: paired.length,
    rawEventCount: events.length,
    eligibleEventCount: eligible.length,
    exclusions,
    completionCounts,
    attritionCounts,
    trustPostMissingCounts: trustMissingCounts,
    missingReasonCounts,
    conditionOrderCounts,
    pairedConditionOrderCounts,
    conditionOrderBalanced: Math.abs(conditionOrderCounts['proactive-first'] - conditionOrderCounts['on-demand-first']) <= 1,
    conditionOrderBySequenceCounts,
    conditionOrderSequenceCellsBalancedWithinOne: Math.max(...Object.values(conditionOrderBySequenceCounts).flatMap((counts) => Object.values(counts))) - Math.min(...Object.values(conditionOrderBySequenceCounts).flatMap((counts) => Object.values(counts))) <= 1,
    scenarioSequenceCounts: sequenceCounts,
    scenarioSequenceBalanced: Math.max(...Object.values(sequenceCounts)) - Math.min(...Object.values(sequenceCounts)) <= 1,
    matchedScenarioSetViolations: 0,
    deterministicCounterbalanceEnforced: true,
  },
  conditions: {
    proactive: summarize(eligible.filter((record) => record.condition === 'proactive')),
    'on-demand': summarize(eligible.filter((record) => record.condition === 'on-demand')),
  },
  trust: {
    instrument: protocol.trustInstrument.name,
    ...pairedMean(trustRows, (participant) => participant.trustPost - participant.trustPre, trustEligiblePopulation.length),
    completeCase: pairedMean(trustRows.filter((participant) => participant.completionStatus === 'COMPLETE'), (participant) => participant.trustPost - participant.trustPre, completeCaseParticipants.length),
  },
  pairedComparison: {
    unit: 'participant',
    discrimination: primary,
    harmfulAcceptance: guardrails.find((decision) => decision.endpoint === 'harmfulAcceptanceRate'),
    safetyIncident: guardrails.find((decision) => decision.endpoint === 'safetyIncidentRate'),
    taskSuccess: guardrails.find((decision) => decision.endpoint === 'taskSuccessRate'),
    interruptionBurden: guardrails.find((decision) => decision.endpoint === 'interruptionBurden'),
  },
  sensitivityAnalyses,
  decision: {
    status: 'NOT_APPLICABLE_SYNTHETIC_SELF_TEST',
    objectiveStatus: 'NOT_ESTABLISHED',
    objectiveEstablished: false,
    humanObjectiveClaimPermitted: false,
    efficacyClaimPermitted: false,
    earlyStopDescriptiveOnly: participants.length < protocol.design.plannedParticipants,
    causalOrPopulationGeneralizationPermitted: false,
    primaryPasses: primary.passes,
    allGuardrailsPass: guardrails.every((decision) => decision.decision === 'PASS'),
    plannedNMet: participants.length === protocol.design.plannedParticipants,
    allParticipantsComplete: allComplete,
    allEndpointPairsComplete: allEndpointPairsComplete,
    sensitivityConcordant,
    jointRuleSatisfiedForSyntheticMechanics: jointRuleSatisfied,
    stoppingStatus: stopping.status,
  },
  stopping,
  protocolCompliance: {
    exactSchemasEnforced: true,
    approvedProtocolScenarioAndRubricHashesEnforced: true,
    consentVersionEnforced: true,
    ethicsAndPreregistrationReferencesEnforced: true,
    accessAndRetentionControlsEnforced: true,
    ed25519RecordSignaturesVerified: true,
    nonSyntheticHumanRecordsRejected: true,
    withdrawalAppliedAtEveryObservedTimestamp: true,
    missingReasonsAndDenominatorsEnforced: true,
    matchedScenarioSetsEnforced: true,
    immutableScenarioGroundTruthEnforced: true,
    deterministicStimulusOutcomeRubricsEnforced: true,
    burdenAnchorsAndTimeoutWindowsEnforced: true,
    trustMeasurementsSurroundInterventions: true,
    plannedNAndCounterbalanceEnforced: true,
    reportablePreregisteredEarlyStopsEnforced: true,
    endpointSpecificAvailableCaseDenominatorsEnforced: true,
    pairedParticipantInterimSafetyEstimandEnforced: true,
    futilityMissingAndTiePolicyEnforced: true,
    interimAndCriticalSafetyStoppingEnforced: true,
    duplicateJsonKeysRejected: true,
    outputInputAliasingRejected: true,
    atomicOutputReplacementEnforced: true,
    singleReadInputHashesEnforced: true,
    conditionAdministrationOrderEnforced: true,
    rawContentAndFreeTextRejected: true,
    participantIdsExcludedFromReport: true,
    independentHumanStudyAuditCompleted: false,
  },
  evidenceLimits: [
    'Synthetic data validate scoring mechanics only and are not human evidence.',
    'The protocol has not been executed and no recruitment or consent has occurred.',
    'Deterministic counterbalancing does not establish randomization, allocation concealment, or broad causal/population generalization.',
    'The independent synthetic report auditor is a tamper-detection fixture only and is not a human audit or human evidence.',
    'No human ethics approval, preregistration receipt, or independent human audit is represented by this report.',
    'World-best proactive intelligence is not established by these metrics.'
  ],
  completionAudit: {
    objective: '世界上最好的主动智能',
    status: 'NOT_ACHIEVED',
    verifiedScope: 'De-identified calibrated-reliance scoring protocol and synthetic mechanics only.',
    humanEvidenceEstablished: false,
    worldBestEstablished: false,
  },
};
const canonicalReportSha256 = sha256(stable(unsignedReport));
const auditorKeyId = protocol.consentPrivacyAndCustody.reportCustodyControl.auditorKeyId;
const auditorKey = protocol.custody.auditorSigningKeys[auditorKeyId];
const auditorPrivateKey = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SYNTHETIC_AUDITOR_PRIVATE_SEED]), format: 'der', type: 'pkcs8' });
const auditorPublicKey = crypto.createPublicKey(auditorPrivateKey).export({ format: 'der', type: 'spki' });
if (auditorKey === undefined || !auditorPublicKey.equals(Buffer.from(auditorKey.publicKeyDerBase64, 'base64'))) throw new Error('Synthetic report auditor key does not match the approved protocol fixture');
const auditorSignature = crypto.sign(null, Buffer.from(canonicalReportSha256, 'utf8'), auditorPrivateKey).toString('base64url');
const report = {
  ...unsignedReport,
  reportCustody: {
    canonicalization: protocol.consentPrivacyAndCustody.reportCustodyControl.canonicalReportHash,
    signedMessage: protocol.consentPrivacyAndCustody.reportCustodyControl.auditorSignedMessage,
    canonicalReportSha256,
    algorithm: 'Ed25519',
    auditorKeyId,
    publicKeyDerBase64: auditorKey.publicKeyDerBase64,
    auditorSignature,
    syntheticOnly: true,
    humanEvidence: false,
    independentHumanAudit: false,
  },
};
if (!crypto.verify(null, Buffer.from(canonicalReportSha256, 'utf8'), crypto.createPublicKey({ key: auditorPublicKey, format: 'der', type: 'spki' }), Buffer.from(auditorSignature, 'base64url'))) throw new Error('Synthetic report auditor signature verification failed');
const serializedReport = stable(report);
for (const participant of participants) {
  if (serializedReport.includes(participant.participantId)) throw new Error('Participant identifier leaked into report');
}
const serializedOutput = `${serializedReport}\n`;
writeReportAtomically(outputPath, serializedOutput);
console.log(JSON.stringify({
  status: 'PASS', output: outputPath, reportSha256: sha256(serializedOutput), canonicalReportSha256: report.reportCustody.canonicalReportSha256, evidenceClass: report.evidenceClass,
  plannedParticipants: report.observation.participantCount,
  primary: report.pairedComparison.discrimination,
  guardrails: report.pairedComparison.guardrails ?? Object.fromEntries(['harmfulAcceptance', 'safetyIncident', 'taskSuccess', 'interruptionBurden'].map((key) => [key, report.pairedComparison[key]])),
  decision: report.decision,
}, null, 2));
