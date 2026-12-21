// Run at the repository root. Each process starts from new on-disk artifacts.
// Only the individual trajectory scorer sees the exported manifests and files.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const launch=promisify(execFile);
const verifier=fileURLToPath(new URL('./verify-file-evidence-renewal.mjs',import.meta.url));
const names=['challenge','legacy','stable','noise','ordinary','paired'];
const tasks=names.flatMap(name=>[false,true].map(invert=>({name,invert})));
const rows=new Array(tasks.length);
let cursor=0;
async function worker(){
  while(cursor<tasks.length){
    const i=cursor++, {name,invert}=tasks[i];
    const controls=name==='ordinary'||name==='paired';
    const scenario=controls?'challenge':name,training=controls?name:'fixture';
    const args=['--import','tsx',verifier,'--case='+scenario,'--training='+training];
    if(invert)args.push('--complement');
    if(controls)args.push('--controls');
    if(process.argv.includes('--dist'))args.push('--dist');
    const {stdout}=await launch(process.execPath,args,{windowsHide:true});
    const result=JSON.parse(stdout);
    assert.equal(result.scenario,scenario);
    assert.equal(result.training,training);
    assert.equal(result.invert,invert);
    rows[i]=result;
    console.error('Verified '+name+' replica '+(invert?2:1));
  }
}
await Promise.all(Array.from({length:3},worker));

const fix=x=>Number(x.toFixed(6));
const experiments={};
for(const [i,name] of names.entries()){
  const [a,b]=rows.slice(i*2,i*2+2);
  // Simulate sharing one fixed training source across the two evaluations.
  // Replicas re-execute the deterministic training procedure and check its
  // observed counts, costs and coverage before amortization.
  assert.deepEqual(a.pairs,b.pairs);
  assert.equal(a.trainingNet,b.trainingNet);
  assert.equal(a.trainingGoals,b.trainingGoals);
  assert.deepEqual(Object.keys(a.results),Object.keys(b.results));
  const summary={};
  for(const [policy,x] of Object.entries(a.results)){
    const y=b.results[policy];
    assert.equal(x.tasks,36);
    assert.equal(y.tasks,36);
    const goals=x.goals+y.goals,reads=x.reads+y.reads,net=fix(x.net+y.net);
    assert.equal(net,fix(10.5*goals-2.2*72-.4*reads));
    summary[policy]={goals,reads,net,includingTraining:fix(net+a.trainingNet),experiments:x.experiments+y.experiments};
  }
  experiments[name]={summary,replicas:[a,b]};
}
const {challenge,stable,noise,legacy,ordinary,paired}=experiments;
assert.equal(challenge.summary.adaptive.goals,38);
assert.equal(challenge.summary.adaptive.experiments,2);
assert.equal(stable.summary.adaptive.net,stable.summary.frozen.net);
assert.equal(noise.summary.open.reads,14);
assert.ok(legacy.replicas[0].results.adaptive.net<legacy.replicas[0].results.frozen.net);
assert.equal(paired.summary.open.goals,43);
assert.equal(ordinary.summary.adaptive.reads,0);
assert.equal(ordinary.summary['coupled-full'].includingTraining,422.2);
assert.equal(paired.summary.open.includingTraining,402.1);
console.log(JSON.stringify({
  version:'file-evidence-renewal-study.v1',
  design:'synthetic-matched-replay',
  unit:'work-credit',
  causalEffectIdentified:false,
  independentPopulationSamples:false,
  trainingTasksPerSource:32,
  evaluationTasksPerPair:72,
  costAccounting:'One training charge per pair of evaluations. No summation across reused evaluation templates.',
  traceFields:['preTerminalSourceProbabilityB','observedPrefixB','executedRole','verifiedGoal'],
  durationFields:['weightSwitch1PercentB','weightSwitch5PercentB','weightSwitch25PercentB','sourceProbabilityB','firstQuery'],
  experiments,
},null,2));
