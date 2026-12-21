import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FileChangeDomain } from '../dist/index.mjs';
import { readFileFiniteEvidenceEvents, createFileFiniteEvidenceStudy } from '../src/runtime/file-finite-evidence-study.ts';

const root=path.resolve(process.argv[2]), p=JSON.parse(fs.readFileSync(path.join(root,'protocol.json')));
const c=p.cases.find(c=>c.mode==='shuffled'&&fs.existsSync(path.join(root,c.id+'.eval.done.json')));
assert.ok(c);
const dir=path.join(root,c.id), raw=fs.readFileSync(path.join(dir,'state.json'));
const state=JSON.parse(raw), cfg=state.config, world=cfg.finiteEvidence.world;
const noEntropy=()=>{throw Error('a read-only study requested new randomness');};
const domain=new FileChangeDomain({...cfg,root:dir,now:()=>state.records.at(-1).observation.at,
 actionEntropy:{...cfg.actionEntropy,draw:noEntropy},finiteFeedbackEntropy:{...cfg.finiteFeedbackEntropy,draw:noEntropy}});
const results=[];
function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e.message).slice(0,250)});}}
test('read-only research entry reproduces the factual event set and all original shuffled draws',()=>{
 const replay=domain.evidenceModelStudy(world).snapshot;
 assert.deepEqual(replay,state.finiteEvidence.model);
 assert.deepEqual(fs.readFileSync(path.join(dir,'state.json')),raw);
});
for(const [stage,delta] of [['query',1],['goal',-1]]){
 test('invalid selection law differing by one of 2^48 cells at '+stage,()=>{
  const s=structuredClone(state), g=s.records[17], q=s.records[16];
  const d=stage==='goal'?g.decision:q.information.decision;
  const k=delta<0?d.chosenModel:d.candidates.find(k=>d.behaviorProbabilities[k]===0);
  assert.ok(k);
  d.behaviorProbabilities[k]+=delta/2**48;
  assert.throws(()=>readFileFiniteEvidenceEvents(s,world),/selection law/);
 });
}
test('foreign entropy source is rejected even when its sampled label would match',()=>{
 const s=structuredClone(state);s.records[17].decision.context.finiteFeedback.sourceId='other-host';
 assert.throws(()=>createFileFiniteEvidenceStudy(s,world),/source mismatch/);
});
test('missing feedback sampling receipt stays unknown',()=>{
 const s=structuredClone(state);delete s.records[17].decision.context.finiteFeedback;
 assert.throws(()=>createFileFiniteEvidenceStudy(s,world),/missing or invalid/);
});
const report={passed:results.every(x=>x.passed),caseId:c.id,node:process.version,results};
if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));if(!report.passed)process.exitCode=1;
