// Disk-backed acceptance panel. No target data or group identifiers reach
// the domain before an action commits. Matched tapes are common to all arms.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {runWindows} from './file-evidence-fixture.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {investmentDraw,scoreInvestment} from './file-investment-score.mjs';

import {crossPanels} from './file-cross-panel.mjs';
import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';
import {contingentPanels} from './file-contingent-panel.mjs';
import {partitionPanels} from './file-partition-panel.mjs';
import {reservePanels} from './file-partition-reserve-panel.mjs';
const studies={
  '--reserve':['reserve',reservePanels,'8e94b90dde9943b6c8a830f697d7dac988db8b7d48ba1f4cb7bf2cfe6c8619b5'],
  '--partition':['partition',partitionPanels,'3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b'],
  '--contingent':['contingent',contingentPanels,'7effbd56c140003a18f30a7d2ef62001d189e7b876585dff1ccb9bb1fbad4e44'],
  '--filter':['joint-filter',filterPanels,'330ff17edf235d0a0ea448481e772fd21c5e97da1b43b00d89d8e6b7a656ed1f'],
  '--marginal':['marginal',marginalPanels,'a6185a4576f605292e26ffe7e33cfb2971cafe49b906301054c26263fdba5789'],
  '--cross':['cross-role',crossPanels,'e8898c87b2899f6f4bb4aa9aedd68db90ac2d715d9e2a2d3a4de975dd984fcfc'],
};
const options=process.argv.slice(2);
for(const arg of options){
  assert.ok(Object.hasOwn(studies,arg)||arg==='--dist'||/^--row=[0-7]$/.test(arg),'unknown study option '+arg);
}
const flags=options.filter(arg=>Object.hasOwn(studies,arg));
assert.ok(flags.length<=1,'select only one study');
const rowOptions=options.filter(arg=>arg.startsWith('--row='));
assert.ok(rowOptions.length<=1,'select only one row');
const [study,loadPanels,expectedSha]=studies[flags[0]]??
  ['joint-action',jointPanels,'936660b6f9a650f346011c4da1035a0191e2c62f4dfff3155ebe1cab0b89c28d'];
const {sha256,panels,protocol}=loadPanels();
assert.equal(sha256,expectedSha);
const rows=panels[0];
const versions=study==='reserve'?{
  reserve:'evidence-partition-reserve.v1',partition:'evidence-partition.v1',free:'evidence-partition.v1',
  frozen:'evidence-partition-source.v1',baseline:'evidence-contingent.v1',prior:'evidence-contingent-source.v1'
}:study==='partition'?{
  partition:'evidence-partition.v1',free:'evidence-partition.v1',frozen:'evidence-partition-source.v1',
  stable:'evidence-partition-stable.v1',fixed:'evidence-partition-fixed.v1',
  baseline:'evidence-contingent.v1',prior:'evidence-contingent-source.v1',
  baselineFree:'evidence-contingent.v1',priorFree:'evidence-contingent-source.v1'
}:study==='contingent'?{
  contingent:'evidence-contingent.v1',free:'evidence-contingent.v1',frozen:'evidence-contingent-source.v1',
  prior:'evidence-marginal-local.v1',sparse:'evidence-contingent-sparse.v1',
  sparseFree:'evidence-contingent-sparse.v1',sparseFrozen:'evidence-contingent-sparse-source.v1',baseline:'evidence-joint-filter.v1'
}:study==='joint-filter'?{
  filter:'evidence-joint-filter.v1',free:'evidence-joint-filter.v1',frozen:'evidence-joint-filter-source.v1',
  local:'evidence-joint-filter-local.v1',prior:'evidence-marginal-local.v1',sparse:'evidence-joint-filter-sparse.v1',
  sparseFree:'evidence-joint-filter-sparse.v1',baseline:'evidence-marginal.v1'
}:study==='marginal'?{
  cross:'evidence-marginal.v1',free:'evidence-marginal.v1',
  source:'evidence-marginal-source.v1',sourceFree:'evidence-marginal-source.v1',
  local:'evidence-marginal-local.v1',localFree:'evidence-marginal-local.v1',
  baseline:'evidence-cross-role.v1'
}:study==='cross-role'?{
  cross:'evidence-cross-role.v1',free:'evidence-cross-role.v1',
  source:'evidence-cross-role-source.v1',sourceFree:'evidence-cross-role-source.v1',
  local:'evidence-cross-role-local.v1',localFree:'evidence-cross-role-local.v1',
  baseline:'evidence-joint-action-source.v1'
}:{
  combined:'evidence-joint-action.v1',free:'evidence-joint-action.v1',
  source:'evidence-joint-action-source.v1',sourceFree:'evidence-joint-action-source.v1',
  learn:'evidence-reliability.v1',passive:'evidence-reliability.v1',oldPassive:'evidence-stream.v1'
};
if(study==='partition'||study==='reserve'){
  assert.equal(rows.length,8);
  if(study==='reserve')assert.deepEqual(Object.keys(versions),protocol.policies);
  else assert.deepEqual(Object.keys(versions).sort(),[...protocol.policies].sort());
}
function informationFor(policy){
  if(study==='partition'||study==='reserve')return ['free','baselineFree','priorFree'].includes(policy)?'none':'value';
  if(study==='contingent'||study==='joint-filter')return ['free','sparseFree'].includes(policy)?'none':'value';
  return (study==='marginal'&&policy==='baseline')||['combined','source','learn','cross','local'].includes(policy)?'value':'none';
}
const tape=events=>events.map(({originalReceipt:p,receipt:a,queryReceipt:q})=>[
  p.predictions.a,p.predictions.b,a.chosenModel,q.chosenModel==='none'?'-':q.chosenModel.slice(8),
  p.behaviorProbabilities.a,a.context.actionRandomization.numerator
]);
async function evaluate(row){
  const dir=mkdtempSync(join(tmpdir(),'dsh-joint-action-'));
  try{
    const source=await runWindows(dir,row.trainA,row.trainB,{draw:investmentDraw});
    const scores={};
    for(const [policy,lookahead] of Object.entries(versions)){
      const trial=await runWindows(dir,row.evalA,row.evalB,{source,tenant:'continuation',lookahead,
        information:informationFor(policy),episodes:12,draw:investmentDraw});
      const score=scoreInvestment({row,source,trial,training:'ordinary',policy,study});
      scores[policy]={...score,tape:tape(trial.exported.events)};
    }
    return {id:row.id,training:tape(source.training.events),scores};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const index=rowOptions[0]?.slice(6);
if(index!==undefined){
  console.log(JSON.stringify(await evaluate(rows[Number(index)])));
}else{
  const runs=[],launch=promisify(execFile);
  let next=0;
  async function worker(){
    while(next<rows.length){
      const i=next++,args=['--import','tsx',fileURLToPath(import.meta.url),'--row='+i];
      args.push(...flags);
      if(process.argv.includes('--dist'))args.push('--dist');
      const {stdout}=await launch(process.execPath,args,{windowsHide:true});
      runs[i]=JSON.parse(stdout);
      assert.equal(runs[i].id,rows[i].id);
      console.error('Verified '+runs[i].id);
    }
  }
  await Promise.all(Array.from({length:4},worker));
  console.log(JSON.stringify({design:'disk-synthetic',sha256,panel:1,runs},null,2)
    .replace(/\[\s+([\d.e+\-]+),\s+([\d.e+\-]+),\s+"([ab])",\s+"([ab-])",\s+([\d.e+\-]+),\s+(\d+)\s+\]/g,'[$1, $2, "$3", "$4", $5, $6]'));
}
