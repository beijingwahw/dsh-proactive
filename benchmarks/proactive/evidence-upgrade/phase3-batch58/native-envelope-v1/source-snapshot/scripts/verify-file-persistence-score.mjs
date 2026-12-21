import fs from 'node:fs';import assert from 'node:assert/strict';import {auditFilePersistence} from './lib/file-persistence-audit.mjs';
const s=JSON.parse(fs.readFileSync('benchmarks/proactive/evidence-upgrade/phase3-batch23/mechanism-v1/state.json')),results=[];
function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message.slice(0,300)});}}
test('sparse same-object coverage remains unidentified without inventing outcomes',()=>{const r=auditFilePersistence(s);assert.equal(r.events,2);assert.ok(r.values.slice(-2).every(x=>x.chosen==='none'&&x.predictedNet===null));assert.equal(r.policyBenefitIdentifiable,false);assert.equal(r.confidenceInterval,null);});
for(const [name,mutate]of [
 ['observation closure is never a successful business goal',x=>{x.records[0].verdict.goalAchieved=true;x.records[0].verdict.netValue=9;}],
 ['missing query execution evidence cannot create a pair',x=>x.operations.records.splice(0,1)],
 ['another decision cannot donate its query result',x=>x.records[0].information.observation.decisionId='foreign'],
 ['duplicate task identity cannot silently replace original provenance',x=>x.records[2].task.id=x.records[0].task.id],
 ['unknown action probability is not filled uniformly',x=>x.records[1].decision.behaviorProbabilities=null],
 ['a different plausible action probability is still wrong',x=>x.records[1].decision.behaviorProbabilities={s0:.5,s1:.5}],
 ['omitted query cost cannot improve recorded net value',x=>{x.records[0].verdict.costs.information=0;x.records[0].verdict.costs.total=.7;x.records[0].verdict.netValue=-.7;}],
 ['original query prediction cannot be replaced at settlement',x=>x.records[0].information.decision.predictions['inspect:s0']=.99],
 ['later evidence cannot be used to rewrite a past transition table',x=>x.records[0].information.decision.context.evidenceValue.model.s0.false.observations++],
 ['source context cannot be relabeled after outcome',x=>x.records[1].task.evidenceFrom.context='other'],
 ['counterfeit unselected pair cannot enter final learned state',x=>x.learner.evidencePersistence.events.push({...x.learner.evidencePersistence.events[0],id:'forged',scope:'s1'})],
 ['query label must follow bytes instead of a self-reported flag',x=>x.records[0].information.observation.qualifies=true],
 ['conditional memory contamination is checked numerically',x=>x.learner.conditionalMemory.arms.s1.successes++],
 ['calibrator contamination is checked numerically',x=>x.learner.plasticity.learner.calibrator.platt.b+=.1],
 ['cost profile contamination is checked numerically',x=>x.learner.plasticity.learner.arms[0][1].tokensMean=10],
 ['event truncation cannot discard a consumed learning identity',x=>x.learner.plasticity.received.pop()],
 ['world forecasts cannot use the final exposure count',x=>{x.records[0].decision.context.rawPredictions.s0=.99;x.records[0].information.decision.context.evidenceValue.currentChange.s0=.99;}]
])test(name,()=>{const x=structuredClone(s);mutate(x);assert.throws(()=>auditFilePersistence(x));});
const r={suite:'file-persistence-independent-score',results},arg=process.argv.indexOf('--report');if(arg>=0)fs.writeFileSync(process.argv[arg+1],JSON.stringify(r,null,2));console.log(JSON.stringify(r,null,2));if(results.some(x=>!x.passed))process.exitCode=1;
