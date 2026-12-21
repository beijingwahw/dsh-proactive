import {createPartitionProfiler} from '../src/runtime/file-evidence-partition.ts';
// Same planning functions as the runtime, without filesystem side effects.
// The independent reviewer reconstructs the predictions from a separate
// transition matrix and scores this tape against the panel after the fact.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {crossPanels} from './file-cross-panel.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {streamProfile} from '../src/runtime/file-evidence-stream.ts';
import {planHorizon,horizonValidity} from '../src/runtime/file-evidence-horizon.ts';
import {sampleFileAction} from '../src/runtime/file-action-sampling.ts';
import {FileTaskMemory} from '../src/runtime/file-task-memory.ts';
import {investmentDraw} from './file-investment-score.mjs';

import {createJointProfiler,jointForecast} from '../src/runtime/file-evidence-joint-filter.ts';
import {crossProfile,crossValidity,marginalForecast} from '../src/runtime/file-evidence-cross-role.ts';

import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';
import {contingentPanels} from './file-contingent-panel.mjs';
const filtering=process.argv.includes('--filter');
const marginal=process.argv.includes('--marginal');
const contingent=process.argv.includes('--contingent');
assert.ok(process.argv.filter(k=>['--filter','--marginal','--cross','--contingent'].includes(k)).length<=1);
const cross=marginal||process.argv.includes('--cross');
const scopes=['a','b'];
const versions=contingent?{contingent:'contingent',free:'contingent',frozen:'contingentSource',prior:'marginalLocal',
  sparse:'contingentSparse',sparseFree:'contingentSparse',sparseFrozen:'contingentSparseSource',baseline:'filter'}:filtering?{filter:'filter',free:'filter',frozen:'filterSource',local:'filterLocal',prior:'marginalLocal',
  sparse:'filterSparse',sparseFree:'filterSparse',baseline:'marginal'}:marginal?{cross:'marginal',free:'marginal',source:'marginalSource',sourceFree:'marginalSource',
  local:'marginalLocal',localFree:'marginalLocal',baseline:'cross'}:cross?{cross:'cross',free:'cross',source:'crossSource',sourceFree:'crossSource',
  local:'crossLocal',localFree:'crossLocal',baseline:'jointActionSource'}:{combined:'jointAction',free:'jointAction',source:'jointActionSource',sourceFree:'jointActionSource',
  learn:'reliable',passive:'reliable',oldPassive:'stream'};
const changes={a:Array(32).fill(true),b:Array(32).fill(true)};
const byRole=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
const expected=p=>10*p-.2-.1-1-.4-.5*(1-p);
const best=ps=>expected(ps.b)>expected(ps.a)?'b':'a';
function act(phase,i,ps,preferred,query,lockedDraw=investmentDraw(phase+'-'+i,'action')){
  const draw=lockedDraw;
  const {chosen,probabilities}=sampleFileAction(scopes,preferred,draw);
  return [ps.a,ps.b,chosen,query,probabilities.a,draw];
}
export function collect(observe){
  const memory=new FileTaskMemory(scopes,{version:'coupled-task-evidence.v1',halfLifeTasks:4});
  const labels=byRole(()=>[]),tape=[];
  for(let i=0;i<32;i++){
    const at=1_000_000+3000*i;
    memory.advance(at);
    const ps=byRole(s=>((1+i)/(2+i))*memory.predict(s));
    const cell=act('train',i,ps,best(ps),'-');
    tape.push(cell);
    const y=observe('train',i,cell[2]);
    memory.observe(cell[2],y,at);
    for(const s of scopes)labels[s].push(s===cell[2]?y:null);
  }
  return {labels,tape};
}
export function evaluate(observe,labels,policy,mode=versions[policy],paid,withhold=false){
  const partition=mode.startsWith('partition'),exact=mode.startsWith('marginal'),filtered=partition||mode.startsWith('filter')||mode.startsWith('contingent'),contingentMode=mode.startsWith('contingent'),paired=filtered||exact||mode.startsWith('cross'),joint=paired||mode.startsWith('joint');
  const active=paid??(contingent||filtering?!['free','sparseFree'].includes(policy):(marginal&&policy==='baseline')||['combined','learn','source','cross','local'].includes(policy));
  const fit=partition?createPartitionProfiler():filtered?createJointProfiler():null;
  const kind=partition?(mode==='partitionStable'?'stable':mode==='partitionFixed'?'fixed':'adaptive'):
    (mode==='filterSparse'||mode==='contingentSparse'||mode==='contingentSparseSource')?'sparse':mode==='filterLocal'?'local':'full';
  const history=byRole(()=>[]),tape=[];
  for(let episode=0;episode<12;episode++){
    const past=paired?byRole(s=>Array.from({length:mode.endsWith('Source')?0:episode},(_,g)=>
      history[s].slice(g*3,g*3+3).map(y=>y===null?'?':String(+y)).join(''))):null;
    const profile=filtered?fit(scopes,labels,past,kind):paired?crossProfile(scopes,labels,past,mode.endsWith('Local')):byRole(s=>streamProfile(labels[s],mode==='jointActionSource'?[]:history[s],
      mode==='stream'?'stream':'reliability'));
    const masks=byRole(()=>'');
    let reads=1;
    for(let tick=0;tick<3;tick++){
      const i=episode*3+tick;
      const current=filtered?jointForecast(scopes,profile,masks).validity:exact?marginalForecast(scopes,profile,masks).validity:paired?crossValidity(scopes,profile,masks):null;
      const ps=byRole(s=>{
        if(paired)return 33/34*current[s];
        const mask=mode==='stream'?[...masks[s]].map((x,j)=>profile[s].supported[j][tick]?x:'?').join(''):masks[s];
        return 33/34*horizonValidity(profile[s].weights,mask);
      });
      const draw=investmentDraw('eval-'+i,'action');
      const offer=joint||active&&reads&&tick<2?planHorizon({scopes,profile,masks,tick,changes,reads,
        disableReads:!active,remaining:3-tick,draw,renewal:{mode,episode,episodes:12,belief:{a:1,b:1}}}):undefined;
      const query=active&&offer&&offer.selected!=='none'?offer.selected.slice(8):'-';
      // Negative control: consume the proposed slot, release no label and bill no fee.
      const acquired=withhold?'-':query;
      const cell=act('eval',i,ps,joint?offer.experiment.preferred:best(ps),acquired,draw);
      tape.push(cell);
      if(query!=='-')reads--;
      for(const s of scopes){
        const label=s===cell[2]||s===acquired?observe('eval',i,s):null;
        masks[s]+=label===null?'?':String(+label);
        history[s].push(label);
      }
    }
  }
  return tape;
}
export function simulate(row){
  function observe(phase,i,s){return row[phase+s.toUpperCase()][i]==='1';}
  const {labels,tape}=collect(observe);
  const scores={};
  for(const policy of Object.keys(versions))scores[policy]={tape:evaluate(observe,labels,policy)};
  return {id:row.id,training:tape,scores};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {panels,sha256}=contingent?contingentPanels():filtering?filterPanels():marginal?marginalPanels():cross?crossPanels():jointPanels();
  assert.equal(sha256,contingent?'7effbd56c140003a18f30a7d2ef62001d189e7b876585dff1ccb9bb1fbad4e44':filtering?'330ff17edf235d0a0ea448481e772fd21c5e97da1b43b00d89d8e6b7a656ed1f':marginal?'a6185a4576f605292e26ffe7e33cfb2971cafe49b906301054c26263fdba5789':cross?'e8898c87b2899f6f4bb4aa9aedd68db90ac2d715d9e2a2d3a4de975dd984fcfc':'936660b6f9a650f346011c4da1035a0191e2c62f4dfff3155ebe1cab0b89c28d');
  const batches=panels.map((rows,i)=>{
    const runs=rows.map(simulate);
    console.error('Simulated panel '+(i+1));
    return runs;
  });
  const first=new URL('../benchmarks/proactive/evidence-upgrade/'+(contingent?'contingent-v1':filtering?'joint-filter-v1':marginal?'marginal-v1':cross?'cross-role-v1':'joint-action-v1')+'/disk.json',import.meta.url);
  // The disk version also stores event-level scores. Compare every cell
  // with it before reporting the expansion.
  const disk=JSON.parse(readFileSync(first));
  assert.equal(disk.sha256,sha256);
  assert.equal(disk.panel,1);
  assert.equal(disk.runs.length,8);
  for(const [j,r] of batches[0].entries()){
    const real=disk.runs[j];
    assert.equal(r.id,real.id);
    assert.deepEqual(r.training,real.training);
    for(const policy of Object.keys(versions))assert.deepEqual(r.scores[policy].tape,real.scores[policy].tape);
  }
  console.log(JSON.stringify({sha256,design:'synthetic-simulation',batches}));
}
