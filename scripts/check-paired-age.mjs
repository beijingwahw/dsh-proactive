import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {choosePairedRead,isPairedRead} from '../src/runtime/file-paired-read.ts';
import {FileChangeDomain} from '../dist/index.mjs';

const joint={version:'joint-pair.v1',counts:[4,2,2,4],scopes:['x','y'],windowIds:[]};
const position={slot:1,previousTask:null,alreadySpent:false};
const row=(id,t,x,y)=>({task:{id,phase:'eval',windowEnd:t,deadlineAt:t+1},decision:{id:'decision-'+id},
  observation:{at:t},verdict:{status:'not-executed',goalAchieved:null,changed:{x,y}}});
const history=[row('one',1,true,false),row('two',2,false,false)];
function select(rule,entries=history,pos=position,at=3){
  assert.ok(isPairedRead(rule),'registered age rule must be admitted');
  return choosePairedRead(rule,joint,entries,'full',pos,at);
}
for(const [letter,i] of [['a',0],['b',1]])for(const n of [1,2])for(const when of ['first','second']){
  const rule='paired-age-'+letter+n+'-'+when+'.v1';
  const quiet=i===1||n===1;
  const r=select(rule);
  assert.equal(r.selected!=='none',quiet===(when==='first'));
  assert.equal(r.cadence.quiet,quiet);
  assert.equal(r.cadence.scope,joint.scopes[i]);
  assert.deepEqual(r.cadence.sources,history.slice(-n).map(v=>v.decision.id));
  assert.equal(select(rule,history,{slot:2,previousTask:'two',alreadySpent:true}).selected,'none');
  assert.notEqual(select(rule,history,{slot:2,previousTask:'two',alreadySpent:false}).selected,'none');
}
assert.equal(isPairedRead('paired-age-a3-first.v1'),false);
const fallback='paired-age-b2-second.v1';
for(const invalid of [history.slice(1),[history[0],{...history[1],observation:{at:100}}],[
  history[0],{...history[1],verdict:{...history[1].verdict,status:'result-missing'}}]]){
  const r=select(fallback,invalid);
  assert.equal(r.cadence.quiet,null);
  assert.notEqual(r.selected,'none');
}
const corrected={...history[1],originalResult:{observation:{at:2},verdict:{status:'not-executed',changed:{x:false,y:true}}}};
assert.equal(select(fallback,[history[0],corrected]).cadence.quiet,false);
assert.equal(select(fallback,history,position,1).cadence.quiet,null);
console.log('Eight age rules, verified quiet skips, unknown/late evidence, as-of cutoff, original result and spent allowance verified.');

const root=fs.mkdtempSync(path.join(os.tmpdir(),'cadence-restore-'));
try {
  const input=path.join(root,'input');fs.mkdirSync(input);
  for(const scope of joint.scopes)fs.writeFileSync(path.join(input,scope+'.txt'),'initial');
  let now=10000;
  const options={root,now:()=>now,scopes:joint.scopes,mode:'full',seed:3,tenantId:'restore-age',objective:'change',
    forecast:'task-window',byteChangeModel:'joint-pair.v1',information:'value',trainingInformation:'none',
    informationBudget:2,acquisitionRule:'paired-age-a1-second.v1',dispatchPolicy:'observed-value',
    actionSampling:'epsilon-uniform-48.v1',actionEntropy:{method:'host-uniform-48.v1',sourceId:'age-fixture',draw:()=>0}};
  const d=new FileChangeDomain(options);
  const t=(id,phase)=>({id,phase,windowStart:now,windowEnd:now+1000,deadlineAt:now+2000});
  const initial=await d.plan(t('initial','train'));
  now+=1000;await d.execute('initial');d.settle('initial');
  now+=1000;
  const decision=await d.plan(t('pair-start','eval'));
  const receipt=decision.information.decision;
  assert.equal(receipt.chosenModel,'none');
  assert.equal(receipt.context.pairedRead.cadence.quiet,true);
  assert.deepEqual(receipt.context.pairedRead.cadence.sources,[initial.decision.id]);
  const file=path.join(root,'state.json'),snapshot=fs.readFileSync(file);
  assert.deepEqual(new FileChangeDomain(options).snapshot(),d.snapshot());
  const corrupt=JSON.parse(snapshot);
  corrupt.records.at(-1).information.decision.context.pairedRead.cadence.quiet=false;
  fs.writeFileSync(file,JSON.stringify(corrupt));
  assert.throws(()=>new FileChangeDomain(options),/recovery contradicts original evidence/);
}finally{fs.rmSync(root,{recursive:true,force:true});}
console.log('Recovery reproduced a real unspent decision and rejected its altered quiet-history receipt.');
