import fs from 'node:fs';

const baseline = new URL('../../benchmarks/proactive/evidence-upgrade/phase3-batch9/public-abi.json', import.meta.url);
const {names} = JSON.parse(fs.readFileSync(baseline, 'utf8')).abi.rootRuntimeExports;
// Explicit additions documented in docs/current-frontier.md. Keep the
// original ABI snapshot immutable and reject unlisted names in either direction.
const publicEvidence = {
  EvidenceValidityModel: ['observe','estimate','quote','snapshot','restore'],
  CounterfactualDecisionLedger: ['capture','settle','after','snapshot'],
  ExecutionStateTree: ['append','reconcile','revise','promotionEvidence'],
  FileTrajectoryJournal: ['append','after','hashAt','snapshot'],
  FileTrajectoryPolicyConsumer: ['consume','snapshot'],
  FileTrajectoryPolicyLearningBridge: ['consume','snapshot'],
  FileTrajectoryPolicyAttribution: ['consume','snapshot'],
  FileTrajectoryRuntime: ['sync','after','snapshot'],
  FileTrajectoryWorldModel: ['fit','predict','score','snapshot'],
  InspectionReserve: ['rank','prepare','plan','settle'],
  PlasticityLoop: ['forecast','observeTask','snapshotState','restoreState'],
  attachPlasticity: [],
  deriveClockBound: [],
  anchorRunEndAtMs: [],
  isWithinClockBound: [],
  evaluateActiveInformationValue: [],
  priceActiveInformation: [],
  boundSignalGain: [],
  downstreamValue: [],
  forecastSignalWindow: [],
  planSignalRead: [],
  signalResponse: [],
  signalResponses: [],
  matchesSignalResponse: [],
  matchesTrialQuery: [],
  trialOpportunity: [],
  needsTrialDraw: [],
  exportFileTrajectory: [],
  selectFileEvidencePlan: [],
  syncFileTrajectorySnapshot: [],
};
const signalVersions = {
  AGE_GUARD: 'age-guarded-query.v1', SIGNAL_GUARD: 'guarded-query.v1',
  DIRECTED_QUERY: 'directed-query.v1', DOWNSTREAM_QUERY: 'downstream-query.v1',
  SIGNAL_TRIAL: 'paired-query.v1', SIGNAL_RELEASE_TRIAL: 'paired-signal-release.v1',
  FORECAST_RELEASE_TRIAL: 'paired-signal-release.v2',
  RENEWING_CHANNEL: 'renewing-channel.v1',
};
const expected = [...names, ...Object.keys(signalVersions), 'FILE_FINITE_SUITE_METRIC', 'FileCollectionBudget', 'FileFiniteGoalEvidenceProvider',
  'FileFiniteReleaseController', 'compileFileFiniteProgram', 'recoverAbandonedFileFiniteLease', 'validateFileFiniteProgram',
  'FILE_MISSED_CHANGE_COST', 'FILE_TRAJECTORY_PROMOTION_METRIC', 'FilePolicyPromotionEnvelope',
  'FileTrajectoryConsumerGapError', ...Object.keys(publicEvidence)].sort();

export function hasApprovedRootExports(api) {
  const actual = Object.keys(api).sort();
  return actual.length === expected.length && actual.every((name, index) => name === expected[index]) &&
    Object.entries(signalVersions).every(([name, version]) => api[name] === version) &&
    Object.entries(publicEvidence).every(([name, methods]) => typeof api[name] === 'function' &&
      methods.every(method => typeof api[name].prototype?.[method] === 'function'));
}
