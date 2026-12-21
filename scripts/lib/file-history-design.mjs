import { randomBytes, randomInt } from 'node:crypto';

const scopes = ['s0', 's1'];
const draw = () => randomBytes(6).readUIntBE(0, 6);
export const arms = [
  ['full', 'value'], ['frozen', 'value'], ['reset', 'value'],
  ['shuffled', 'value'], ['static', 'value'], ['full', 'none']
];
export const histories = ['direct', 'uncorrelated', 'inverse'];
export const futures = ['direct', 'inverse'];
const trainingSignals = [0, 1, 0, 1, 0, 0, 1, 1];
const trainingGoals = {
  direct: [0, 1, 0, 1, 0, 1, 0, 1],
  uncorrelated: [0, 0, 1, 1, 0, 1, 0, 1],
  inverse: [1, 0, 1, 0, 0, 1, 0, 1]
};
const evaluationSignals = [1, 0, 0, 1, 0, 1, 1, 0];
export function revisions(history, future) {
  return [
    ...trainingSignals.map((q, i) => [q, trainingGoals[history][i]]),
    ...evaluationSignals.map(q => [q, future === 'direct' ? q : 1 - q])
  ];
}
export function prepareDesign() {
  const cases = histories.flatMap(history => futures.flatMap(future =>
    arms.map(([mode, queryControl]) => ({ id: randomBytes(8).toString('hex'), history, future, mode, queryControl }))));
  for (let i = cases.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cases[i], cases[j]] = [cases[j], cases[i]];
  }
  const context = randomBytes(12).toString('hex');
  const pairs = Array.from({ length: 16 }, (_, i) => {
    const start = 10000 + i * 6000, phase = i < 8 ? 'train' : 'eval';
    const queryId = randomBytes(12).toString('hex'), id = randomBytes(12).toString('hex');
    const target = { id, windowStart: start + 3000, windowEnd: start + 4000, deadlineAt: start + 5000 };
    return { query: { id: queryId, phase, purpose: 'observation-only', windowStart: start, windowEnd: start + 1000,
      deadlineAt: start + 2000, evidencePlan: { context, target } },
      goal: { ...target, phase, informationAccess: 'unavailable', evidenceFrom: { context, taskId: queryId } } };
  });
  const entropy = Object.fromEntries(pairs.flatMap(({ query, goal }) => [query, goal].map(t =>
    [t.id, { prior: draw(), action: draw(), feedback: draw() }])));
  const world = { version: 'file-finite-evidence-world.v2', scopes,
    assumptions: ['independent-pairs-given-model-and-context', 'all-scopes-revised', 'on-time-valid-manifest',
      'query-does-not-alter-target', 'selection-uses-only-recorded-history-and-acquired-query'],
    models: [0, 1].map(m => ({ id: 'm' + m, prior: m ? .35 : .65, contexts: {
      [context]: [false, true].flatMap(q => [false, true].map(y => ({
        query: [q, !q], goal: [y, !y], probability: (q === y) === (m === 0) ? .45 : .05
      }))) } })) };
  const tenantId = 'paired-file-history';
  const processCostProfile = { version: 'file-finite-process-cost.v1', tenantId, id: 'equal-branch-estimate', revision: 1,
    fittedAt: 1000, validUntil: 200000, source: { kind: 'host-estimate', evidenceIds: ['declared-equal-branch-cost'] },
    scope: 'pair-processing-excluding-domain-tariff', rates: { cpuMs: .001, wallMs: .0001 },
    contexts: { [context]: Object.fromEntries(['none', ...scopes.map(s => 'inspect:' + s)].map(k => [k, { cpuMs: 100, wallMs: 100 }])) } };
  const config = { tenantId, scopes, seed: 17, objective: 'valid-config', forecast: 'task-window', information: 'value',
    trainingInformation: 'value', informationBudget: 16, observationLearning: 'verified-query-closure.v1',
    evidencePersistence: { version: 'acquired-transition.v1', maxLagMs: 3000, minimumPairs: 1 },
    actionSampling: 'epsilon-uniform-48.v1', finiteEvidence: { version: 'file-finite-policy.v6', world, pairs, horizon: 2,
      tariffBudget: 64, maxNodes: 50000, forecastGuard: { version: 'conditional-goal-claim.v1', alpha: .05, bet: .5 },
      diagnostic: { version: 'bounded-value-probe.v1', maxQueries: 0, maxCost: 0 }, processCostProfile } };
  return { version: 'file-history-intervention.v1', config, cases, entropy, budgetPerPhase: { cpuMs: 30000, wallMs: 60000 },
    scores: { unit: 'work-credit', goal: 10, cpuMs: .001, wallMs: .0001, firstTask: true,
      contrasts: ['same-future paired histories', 'same-history same-future ablations'], populationInference: false },
    scopesOfMeasurement: ['whole training job', 'whole evaluation job including recovery'], modelTokens: 0 };
}
export function actorConfig(p, c) {
  const definition = p.config.finiteEvidence;
  let world=definition.world;
  if(c.estimator){
    const field=world.transition?'transition':'temporal';
    world={...world,[field]:{...world[field],estimator:c.estimator}};
  }
  return { ...p.config, mode: c.mode, ...(c.mode === 'shuffled' ? { feedbackAblation: 'observed-scope-permutation.v1' } : {}),
    finiteEvidence: { ...definition, world, queryControl: c.queryControl } };
}

const temporalPatterns = {
  'isolated-noise': '00010000', reversal: '11111111', return: '00111000', alternating: '10101010'
};
function shuffle(values) {
  for (let i = values.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}
export function temporalDesign() {
  const p = prepareDesign();
  p.version = 'file-temporal-comparison.v1';
  const world = p.config.finiteEvidence.world;
  world.version = 'file-finite-evidence-world.v3';
  world.assumptions[0] = 'independent-emissions-given-current-mechanism-and-context';
  world.temporal = { redrawProbability: .25, estimator: 'filtered' };
  const controls = [...arms.map(([mode, queryControl]) => ({ mode, queryControl, estimator: 'filtered' })),
    ...['stationary','last-pair'].map(estimator => ({ mode:'full',queryControl:'value',estimator }))];
  p.cases = shuffle(['direct','inverse'].flatMap(history => Object.keys(temporalPatterns).flatMap(future =>
    controls.map(control => ({ id: randomBytes(8).toString('hex'), history, future, ...control })))));
  const balanced = () => shuffle([0,0,0,0,1,1,1,1]);
  p.stimuli = Object.fromEntries(['direct','inverse'].map(k => [k, [...balanced(),...balanced()]]));
  p.scores.contrasts = ['equal model family, transition law, task tape and resource ceiling within each stream',
    'first target, eight evaluation targets, factual Brier, paid queries, evaluation net and lifetime net'];
  return p;
}
export function temporalRevisions(p, c) {
  const prior = Number(c.history === 'inverse');
  return p.stimuli[c.history].map((q, i) => {
    const flipped = i < 8 ? Number(i === 3) : Number(temporalPatterns[c.future][i - 8]);
    return [q, q ^ prior ^ flipped];
  });
}

export function transitionDesign(){
  const p=prepareDesign(),world=p.config.finiteEvidence.world,emissions=world.models;
  p.version='file-transition-family-comparison.v1';
  world.version='file-finite-evidence-world.v4';
  world.assumptions[0]='independent-emissions-given-current-mechanism-and-context';
  world.models=[0,1,2,3].map(i=>({id:'m'+i,prior:(i<2?.625:.375)*(i%2?.375:.625),contexts:structuredClone(emissions[i%2].contexts)}));
  const matrix=learn=>world.models.map((_,i)=>world.models.map((_,j)=>{
    if(Math.floor(i/2)!==Math.floor(j/2))return 0;
    const stay=learn&&i>=2?.125:.875;
    return i===j?stay:1-stay;
  }));
  world.transition={families:['f0','f0','f1','f1'],matrix:matrix(true),referenceMatrix:matrix(false),estimator:'joint'};
  const controls=[...arms.map(([mode,queryControl])=>({mode,queryControl,estimator:'joint'})),
    ...['reference','last-pair'].map(estimator=>({mode:'full',queryControl:'value',estimator}))];
  p.cases=shuffle(['blocks','interleaved'].flatMap(history=>['hold','flip','doublets'].flatMap(future=>
    controls.map(control=>({id:randomBytes(8).toString('hex'),history,future,...control})))));
  // Within each intersection of the two training assignments, both signal
  // values occur once. This matches both marginal file distributions.
  const training=Array(8);
  for(let block=0;block<2;block++)for(let parity=0;parity<2;parity++){
    const bit=randomInt(2),i=block*4+parity;training[i]=bit;training[i+2]=1-bit;
  }
  p.stimuli=[...training,...shuffle([0,0,0,0,1,1,1,1])];
  p.scores.contrasts=['same future under blocked or interleaved histories','joint vs fixed transition, retrieval, frozen, reset, shuffled, static, no evaluation query',
    'first action, Brier, observed task net after metering by phase and lifetime'];
  return p;
}
export function transitionRevisions(p,c){
  const history=c.history==='blocks'?'00001111':'01010101';
  const future={hold:'11111111',flip:'01010101',doublets:'00110011'}[c.future];
  return p.stimuli.map((q,i)=>[q,q^Number((history+future)[i])]);
}

export function regimeDesign(){
  const p=transitionDesign(),world=p.config.finiteEvidence.world;
  p.version='file-regime-switch-comparison.v1';
  world.version='file-finite-evidence-world.v5';
  const t=world.transition;
  // Regime selection precedes the local state transition. The fixed-regime
  // reference uses the same two local laws and the same physical world.
  t.referenceMatrix=t.matrix;
  t.matrix=world.models.map((_,i)=>world.models.map((_,j)=>{
    const newRegime=Math.floor(j/2);
    const regimeProbability=Math.floor(i/2)===newRegime?7/8:1/8;
    const stay=newRegime===0?7/8:1/8;
    return regimeProbability*(i%2===j%2?stay:1-stay);
  }));
  const controls=[...arms.map(([mode,queryControl])=>({mode,queryControl,estimator:'joint'})),
    ...['reference','last-pair'].map(estimator=>({mode:'full',queryControl:'value',estimator}))];
  p.cases=shuffle(['persistent','alternating'].flatMap(history=>['steady','changed'].flatMap(future=>
    [0,1].flatMap(mirror=>controls.map(control=>({id:randomBytes(8).toString('hex'),history,future,mirror,...control}))))));
  p.stimuli=[...shuffle([0,0,0,0,1,1,1,1]),...shuffle([0,0,0,0,1,1,1,1])];
  p.regimeExperiment={lastTrainingRelation:randomInt(2),switchIndex:randomInt(2,5),trackingThreshold:.6,
    endpoint:'first pre-query decision reaching the new regime threshold after tracking the old regime immediately before the switch',
    censoring:'null for no crossing before end; ineligible if old regime was not tracked',
    stableControl:'crossings into opposite regime from the matched evaluation index',
    primary:'paired evaluation net after paid observations and metered CPU and elapsed time'};
  p.scores.contrasts=['matched fixed-regime estimator, retrieval, no-query and four learning ablations',
    'scheduled change vs stable continuation, matched eval signals and their complements','first pre-action detection and stable false alarms'];
  return p;
}

export function regimeRevisions(p,c){
  const alternating=c.history==='alternating',last=p.regimeExperiment.lastTrainingRelation;
  let relation=last;
  return p.stimuli.map((signal,i)=>{
    if(i<8)return [signal,signal^(last^Number(alternating&&((7-i)%2===1)))];
    const changed=c.future==='changed'&&i-8>=p.regimeExperiment.switchIndex;
    if(alternating!==changed)relation^=1;
    const query=signal^c.mirror;
    return [query,query^relation];
  });
}
