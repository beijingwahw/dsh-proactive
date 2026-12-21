import {makePartitionOracle} from './evidence-partition-oracle.mjs';
// Score all outcomes from frozen labels, replay each policy without
// importing its implementation, and reconcile the disk panel exactly.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossPanels} from './file-cross-panel.mjs';
import {jointPanels} from './file-joint-panel.mjs';
import {train,verifyAction} from './review-file-evidence-reliability.mjs';
import {fitStream,fitReliability} from './file-evidence-horizon-score.mjs';
import {renewalForecast,priceRenewal} from './evidence-renewal-oracle.mjs';

import {makeFilterOracle,filterForecast} from './evidence-joint-filter-oracle.mjs';
import {crossForecast,fitCross,priceCross,exactForecast} from './evidence-cross-role-oracle.mjs';

import {marginalPanels} from './file-marginal-panel.mjs';
import {filterPanels} from './file-filter-panel.mjs';
import {contingentPanels} from './file-contingent-panel.mjs';
const filtering=process.argv.includes('--filter');
const marginal=process.argv.includes('--marginal');
const contingent=process.argv.includes('--contingent');
assert.ok(process.argv.filter(k=>['--filter','--marginal','--cross','--contingent'].includes(k)).length<=1);
const cross=marginal||process.argv.includes('--cross');
const base=new URL('../benchmarks/proactive/evidence-upgrade/'+(contingent?'contingent-v1':filtering?'joint-filter-v1':marginal?'marginal-v1':cross?'cross-role-v1':'joint-action-v1')+'/',import.meta.url);
const scopes=['a','b'],byRole=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
const changes=byRole(()=>Array(32).fill(true));
const modes=contingent?{contingent:'contingent',free:'contingent',frozen:'contingentSource',prior:'marginalLocal',
  sparse:'contingentSparse',sparseFree:'contingentSparse',sparseFrozen:'contingentSparseSource',baseline:'filter'}:filtering?{filter:'filter',free:'filter',frozen:'filterSource',local:'filterLocal',prior:'marginalLocal',
  sparse:'filterSparse',sparseFree:'filterSparse',baseline:'marginal'}:marginal?{cross:'marginal',free:'marginal',source:'marginalSource',sourceFree:'marginalSource',
  local:'marginalLocal',localFree:'marginalLocal',baseline:'cross'}:cross?{cross:'cross',free:'cross',source:'crossSource',sourceFree:'crossSource',
  local:'crossLocal',localFree:'crossLocal',baseline:'jointActionSource'}:{combined:'jointAction',free:'jointAction',source:'jointActionSource',sourceFree:'jointActionSource',
  learn:'reliable',passive:'reliable',oldPassive:'stream'};
const policies=Object.keys(modes);
const comparisons=contingent?{
  primary:['contingent','baseline'],transfer:['contingent','prior'],acquisition:['contingent','free'],online:['contingent','frozen'],
  shrinkage:['sparse','contingent'],sparseTransfer:['sparse','prior'],sparseAcquisition:['sparse','sparseFree'],sparseOnline:['sparse','sparseFrozen']
}:filtering?{
  primary:['filter','baseline'],transfer:['filter','prior'],acquisition:['filter','free'],online:['filter','frozen'],
  restriction:['filter','local'],precision:['local','prior'],shrinkage:['sparse','filter'],
  sparseTransfer:['sparse','prior'],sparseAcquisition:['sparse','sparseFree']
}:cross?{primary:['cross','baseline'],acquisition:['cross','free'],transfer:['cross','local'],
  online:['cross','source'],freeTransfer:['free','localFree'],freeOnline:['free','sourceFree']}:{primary:['combined','oldPassive'],acquisition:['combined','free'],online:['combined','source'],
  planning:['combined','learn'],freePlanning:['free','passive'],staticSource:['free','sourceFree'],
  comparison:['learn','passive']};
const net=(g,q,n)=>(100*g-17*n-5*(n-g)-4*q)/10;
const round=x=>Number(x.toFixed(6));
const sum=(rows,k)=>rows.reduce((n,x)=>n+x[k],0);
const goal=(row,s,i)=>Number(row['eval'+s.toUpperCase()][i]);

export function sequence(row,prior,policy,tape,mode=modes[policy],paid,withhold=false){
  const partition=mode.startsWith('partition'),exact=mode.startsWith('marginal'),filtered=partition||mode.startsWith('filter')||mode.startsWith('contingent'),paired=filtered||exact||mode.startsWith('cross'),joint=paired||mode==='jointAction'||mode==='jointActionSource';
  const active=paid??(contingent||filtering?!['free','sparseFree'].includes(policy):(marginal&&policy==='baseline')||['combined','source','learn','cross','local'].includes(policy));
  assert.equal(tape.length,36);
  const fit=partition?makePartitionOracle():filtered?makeFilterOracle():null;
  const kind=partition?(mode==='partitionStable'?'stable':mode==='partitionFixed'?'fixed':'adaptive'):
    (mode==='filterSparse'||mode==='contingentSparse'||mode==='contingentSparseSource')?'sparse':mode==='filterLocal'?'local':'full';
  const past=byRole(()=>[]),opportunities=[];
  let forfeited=0,loss=0,goals=0,reads=0,shifts=0,strict=0,duplicate=0;
  const periods=Array.from({length:3},()=>({goals:0,reads:0}));
  for(let episode=0;episode<12;episode++){
    const masks=byRole(()=>'');
    const seen=mode.endsWith('Source')?byRole(()=>[]):past;
    const profile=filtered?fit(prior.labels,seen,scopes,kind):paired?fitCross(prior.labels,seen,scopes,mode.endsWith('Local')):
      byRole(s=>mode==='stream'?fitStream(prior.labels[s],past[s]):
      fitReliability(prior.labels[s],mode==='jointActionSource'?[]:past[s]));
    let allowance=1;
    for(let tick=0;tick<3;tick++){
      const i=3*episode+tick;
      const input={scopes,profile,masks,tick,changes,reads:allowance,disableReads:!active,
      renewal:{episode,episodes:12,mode,belief:{a:1,b:1}},
      ...(partition||mode.startsWith('contingent')?{draw:tape[i][5]}:{} )};
      const validity=filtered?filterForecast(scopes,profile,masks).validity:exact?exactForecast(scopes,profile,masks).validity:paired?crossForecast(scopes,profile,masks):renewalForecast(input).validity;
      const ps=byRole(s=>33/34*validity[s]);
      const offer=paired?priceCross(input):joint||active&&tick<2&&allowance?priceRenewal(input):undefined;
      const choice=offer?.experiment;
      const {action,read,prediction}=verifyAction(tape[i],'eval',i,ps,choice?.preferred);
      const query=active&&offer&&offer.selected!=='none'?offer.selected.slice(8):'-';
      assert.equal(read,withhold?'-':query);
      if(withhold&&query!=='-')forfeited++;
      if(((filtering&&policy==='filter'&&query==='-')||(marginal&&policy==='cross'))&&tick<2&&allowance){
        const next=Object.entries(offer.returns).filter(([key])=>key!=='none').sort((a,b)=>b[1]-a[1]);
        assert.equal(next.length,2);
        const [alternative,amount]=next[0];
        opportunities.push({id:row.id,window:i+1,tick:tick+1,alternative,quotedNet:amount-offer.returns.none});
      }
      if(choice&&choice.preferred!==choice.greedy){
        shifts++;
        if(ps[choice.greedy]-ps[choice.preferred]>1e-10)strict++;
      }
      const gain=goal(row,action,i),paid=Number(read!=='-');
      goals+=gain;
      reads+=paid;
      duplicate+=Number(read===action);
      allowance-=Number(query!=='-');
      assert.ok(allowance>=0);
      loss+=(prediction-gain)**2;
      const period=periods[Math.floor(episode/4)];
      period.goals+=gain;
      period.reads+=paid;
      for(const s of scopes)masks[s]+=s===action||s===read?String(goal(row,s,i)):'?';
    }
    for(const s of scopes)past[s].push(masks[s]);
  }
  const value=net(goals,reads,36);
  const score={trainGoals:prior.trainGoals,trainNet:prior.trainNet,goals,reads,net:value,brier:round(loss/36),total:round(value+prior.trainNet)};
  return {score,loss,shifts,strict,duplicate,periods,opportunities,forfeited};
}
function verifyRow(row,run,disk){
  assert.equal(row.id,run.id);
  assert.deepEqual(Object.keys(run.scores).sort(),[...policies].sort());
  const source=train(row,run.training);
  if(disk){
    assert.equal(disk.id,row.id);
    assert.deepEqual(run.training,disk.training);
    assert.deepEqual(Object.keys(disk.scores).sort(),[...policies].sort());
  }
  const results={};
  for(const k of policies){
    const {tape}=run.scores[k];
    results[k]=sequence(row,source,k,tape);
    if(disk)assert.deepEqual(disk.scores[k],{...results[k].score,tape});
  }
  return results;
}
export function summarize(rows,arms=policies,pairs=comparisons){
  const totals={};
  for(const k of arms){
    const seq=rows.map(r=>r[k]),scores=seq.map(r=>r.score);
    const trainNet=net(sum(scores,'trainGoals'),0,32*rows.length);
    const goals=sum(scores,'goals'),reads=sum(scores,'reads'),value=net(goals,reads,36*rows.length);
    const periods=[0,1,2].map(j=>{
      const parts=seq.map(s=>s.periods[j]);
      return net(sum(parts,'goals'),sum(parts,'reads'),12*rows.length);
    });
    assert.equal(round(periods.reduce((a,b)=>a+b)),value);
    totals[k]={goals,reads,net:value,trainNet,total:round(trainNet+value),priorBrier:round(sum(seq,'loss')/(36*rows.length)),
      shifts:sum(seq,'shifts'),strict:sum(seq,'strict'),duplicate:sum(seq,'duplicate'),periods,...(k==='masked'?{forfeited:sum(seq,'forfeited')}:{})};
  }
  const contrasts=Object.fromEntries(Object.entries(pairs).map(([k,[a,b]])=>[k,round(totals[a].net-totals[b].net)]));
  return {tasks:rows.length*36,totals,contrasts};
}
export function reviewJoint(sim,disk,design,diagnostics){
  const {sha256,panels}=design;
  assert.equal(sha256,contingent?'7effbd56c140003a18f30a7d2ef62001d189e7b876585dff1ccb9bb1fbad4e44':filtering?'330ff17edf235d0a0ea448481e772fd21c5e97da1b43b00d89d8e6b7a656ed1f':marginal?'a6185a4576f605292e26ffe7e33cfb2971cafe49b906301054c26263fdba5789':cross?'e8898c87b2899f6f4bb4aa9aedd68db90ac2d715d9e2a2d3a4de975dd984fcfc':'936660b6f9a650f346011c4da1035a0191e2c62f4dfff3155ebe1cab0b89c28d');
  if(filtering||contingent){
    assert.deepEqual(design.protocol.policies,policies);
    for(const [name,[a,b]] of Object.entries(comparisons))
      assert.equal(design.protocol[name].split(',')[0],a+' minus '+b);
  }
  assert.equal(sim.sha256,sha256);
  assert.equal(sim.design,'synthetic-simulation');
  assert.equal(disk.sha256,sha256);
  assert.equal(disk.panel,1);
  assert.equal(disk.design,'disk-synthetic');
  assert.equal(disk.runs.length,8);
  assert.equal(sim.batches.length,8);
  const rows=sim.batches.map((batch,i)=>{
    assert.equal(batch.length,8);
    return batch.map((run,j)=>verifyRow(panels[i][j],run,i?null:disk.runs[j]));
  });
  const batches=rows.map(batch=>summarize(batch));
  const mechanisms=Object.fromEntries(['persistent','reversal','noisy','short'].map((key,k)=>
    [key,summarize(rows.flatMap(batch=>batch.slice(2*k,2*k+2)))]));
  const pooled=summarize(rows.flat());
  if(diagnostics){assert.ok(marginal||filtering||contingent);Object.assign(diagnostics,diagnose(rows,sim,panels,pooled));}
  const required=contingent?['primary','acquisition','transfer','online']:filtering||cross?['primary','acquisition','transfer','online']:['primary','acquisition','online','planning'];
  const gate=required.every(k=>pooled.contrasts[k]>0&&batches[0].contrasts[k]>0);
  return {sha256,syntheticOnly:true,independentRows:false,causalEffectIdentified:false,automaticPromotion:false,
    matchedDiskEvaluationTasks:8*36*policies.length,gate,comparisons,batches,mechanisms,pooled};
}
// Retrospective only. Paths may have diverged before a reported disagreement.
function diagnose(rows,sim,panels,pooled){
  const offers=rows.flatMap((batch,i)=>batch.flatMap(r=>r[contingent?'contingent':filtering?'filter':'cross'].opportunities.map(o=>({...o,batch:i+1}))));
  const readOptions=[1,2].map(tick=>{
    const at=offers.filter(o=>o.tick===tick).sort((a,b)=>b.quotedNet-a.quotedNet);
    const top=at[0];
    return {tick,offers:at.length,positive:at.filter(o=>o.quotedNet>1e-10).length,
      closest:top?{...top,quotedNet:round(top.quotedNet),withoutCurrentFee:round(top.quotedNet+.4)}:null};
  });
  return {postHoc:!filtering,causalEffectIdentified:false,readOptions,contrasts:actionChanges(sim,panels,pooled,comparisons)};
}
export function actionChanges(sim,panels,pooled,pairs){
  const contrasts={};
  for(const [k,[a,b]] of Object.entries(pairs)){
    const ticks=Array.from({length:3},(_,i)=>({tick:i+1,disagreements:0,wins:0,losses:0,extraReads:0}));
    let firstLoss=null,firstWin=null;
    sim.batches.forEach((batch,i)=>batch.forEach((run,j)=>{
      const row=panels[i][j],right=run.scores[b].tape;
      run.scores[a].tape.forEach((cell,n)=>{
        const other=right[n],record=ticks[n%3];
        const change=goal(row,cell[2],n)-goal(row,other[2],n);
        record.extraReads+=Number(cell[3]!=='-')-Number(other[3]!=='-');
        if(cell[2]!==other[2])record.disagreements++;
        if(!change)return;
        const example={batch:i+1,id:run.id,window:n+1,
          [a]:cell.slice(0,4),[b]:other.slice(0,4),labels:[goal(row,'a',n),goal(row,'b',n)]};
        if(change>0){record.wins++;firstWin??=example;}
        else{record.losses++;firstLoss??=example;}
      });
    }));
    const net=round(10.5*(sum(ticks,'wins')-sum(ticks,'losses'))-.4*sum(ticks,'extraReads'));
    assert.equal(net,pooled.contrasts[k]);
    contrasts[k]={net,ticks,firstWin,firstLoss};
  }
  return contrasts;
}
function mutations(row,run,disk){
    const main=contingent?'contingent':filtering?'filter':cross?'cross':'combined',other=contingent||filtering?'prior':cross?'baseline':'learn';
  const edits=[
    r=>r.training[17][0]+=.01,
    r=>r.scores[main].tape[20][1]+=.01,
    r=>r.scores.free.tape[2][3]='a',
    r=>r.scores[main].tape[0][4]=.5,
    r=>r.scores[contingent||filtering?'frozen':'source'].tape[0][5]++,
    r=>r.scores[contingent?'sparseFree':filtering?'sparseFree':'sourceFree'].tape.pop(),
    r=>r.scores[other].tape[9][2]=r.scores[other].tape[9][2]==='a'?'b':'a',
    r=>delete r.scores[contingent?'prior':filtering?'prior':cross?'localFree':'passive'],
    r=>r.id='other',
  ];
  for(const edit of edits){
    const altered=structuredClone(run);
    edit(altered);
    assert.throws(()=>verifyRow(row,altered));
  }
  const falseScore=structuredClone(disk);
  falseScore.scores[main].net+=1;
  assert.throws(()=>verifyRow(row,run,falseScore));
  return edits.length+1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const load=name=>JSON.parse(readFileSync(new URL(name+'.json',base)));
  const design=contingent?contingentPanels():filtering?filterPanels():marginal?marginalPanels():cross?crossPanels():jointPanels(),disk=load('disk'),sim=load('simulation');
  const diagnostics=filtering||marginal||contingent?{}:undefined;
  const summary=reviewJoint(sim,disk,design,diagnostics);
  if(process.argv.includes('--diagnostics')){
    assert.ok(filtering||marginal||contingent,'diagnostics require a paired evidence mode');
    console.log(JSON.stringify(diagnostics,null,2));
  }
  else if(process.argv.includes('--report'))console.log(JSON.stringify(summary,null,2));
  else{
    assert.deepEqual(summary,load('summary'));
    if(diagnostics)assert.deepEqual(diagnostics,load('diagnostics'));
    const rejected=mutations(design.panels[0][0],sim.batches[0][0],disk.runs[0]);
    console.log(JSON.stringify({status:'PASS',mutations:rejected,matched:summary.matchedDiskEvaluationTasks,
      evaluated:summary.pooled.tasks*policies.length,gate:summary.gate,contrasts:summary.pooled.contrasts}));
  }
}
