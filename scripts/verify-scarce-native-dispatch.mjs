import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {rowLabels,scoreTrajectory,assessNoQuerySupport} from './score-optional-native-dispatch.mjs';
import {auditReleaseWeeks} from './lib/audit-release-week-index.mjs';

const root=fileURLToPath(new URL('../benchmarks/proactive/evidence-upgrade/',import.meta.url));
const dir=path.join(root,'phase3-batch75');
const load=(folder,name)=>{
  const raw=fs.readFileSync(path.join(folder,name));
  return JSON.parse(name.endsWith('.gz')?gunzipSync(raw):raw);
};
const round=x=>Number(x.toFixed(6));
const prefix='full/value/observed-value';
const activeKey=prefix+'/paired-opportunity.v1';
const firstKey=prefix+'/paired-first.v1', secondKey=prefix+'/paired-second.v1';
const noneKey='full/none/observed-value';
function staticPolicies(labels, train, budget){
  // Fixed calendar, exact single read of root, and one of three fixed no-read
  // actions. Select all choices exclusively on the common training prefix.
  const total=(rows,limit,{slot,noRead,fallback})=>{
    let tenths=0,spent=0;
    for(const [i,{labels:bits}] of rows.entries()){
      const read=i%2+1===slot&&spent<limit;
      const choice=read?(bits[0]?'root':fallback):noRead;
      const hit=choice!=='skip'&&bits[choice==='root'?0:1];
      tenths+=100*Number(hit)-7-4*Number(read)-10*Number(choice!=='skip')-5*Number(choice!=='skip'&&!hit)
        -20*Number(!hit&&bits.some(Boolean));
      spent+=Number(read);
    }
    return tenths/10;
  };
  const training=labels.slice(0,train-train%2);
  const rules=[];
  for(const slot of [1,2])for(const noRead of ['root','secondary','skip'])for(const fallback of ['secondary','skip']){
    const rule={slot,noRead,fallback};
    rules.push({...rule,trainingNet:total(training,Math.floor(train/2),rule)});
  }
  const selected=rules.reduce((a,b)=>b.trainingNet>a.trainingNet?b:a);
  return {...selected,holdoutNet:total(labels.slice(train),budget,selected)};
}
function auditPairs(summaries,records){
  const active=summaries[activeKey], first=summaries[firstKey],second=summaries[secondKey],none=summaries[noneKey];
  const pairs=[];
  for(let i=0;i<active.rows.length;i+=2){
    const a=active.rows.slice(i,i+2);
    assert.equal(a.length,2);
    const bought=a.map(x=>x.query!==null);
    assert.ok(bought.filter(Boolean).length<=1);
    const slot=bought[0]?1:bought[1]?2:0;
    const compare=slot===1?first:slot===2?second:none;
    for(let j=0;j<2;j++){
      const predicted=compare.rows[i+j],actual=a[j];
      assert.deepEqual([actual.id,actual.labels,actual.query,actual.actual,actual.actualNet,actual.expectedNet],
        [predicted.id,predicted.labels,predicted.query,predicted.actual,predicted.actualNet,predicted.expectedNet]);
    }
    const sum=(arm,key)=>round(arm.rows[i][key]+arm.rows[i+1][key]);
    const base=sum(none,'actualNet'),both=[sum(first,'actualNet'),sum(second,'actualNet')];
    const query=records[i].query;
    const buyGains=Object.entries(query.context.predictedGain).filter(([key])=>key!=='none').map(([,gain])=>gain);
    assert.ok(buyGains.length&&Number.isFinite(query.context.pairedRead.reservationValue));
    pairs.push({tasks:a.map(r=>r.id),slot,net:sum(active,'actualNet'),
      predictedFirstGain:Math.max(...buyGains),predictedReserve:query.context.pairedRead.reservationValue,
      firstOverSecond:round(both[0]-both[1]),
      integratedFirstOverSecond:round(sum(first,'expectedNet')-sum(second,'expectedNet')),readFirstOverNever:round(both[0]-base),
      readSecondOverNever:round(both[1]-base),regretToHindsight:round(Math.max(base,...both)-sum(active,'actualNet'))});
  }
  return pairs;
}
const report={version:'paired-budget-study.v1',unit:'work credits per 42 holdout tasks',panels:{}};
for(const split of ['development','transfer','holdout']){
  const study=path.join(dir,split),runs=path.join(study,'runs'),protocol=load(study,'protocol.json');
  const inputs=split==='holdout'?path.join(study,'inputs'):split==='development'?path.join(root,'phase3-batch72','inputs'):path.join(root,'phase3-batch74','transfer','inputs');
  const catalog=load(inputs,'release-catalog.json.gz');
  for(const panel of protocol.panels){
    const tape=load(runs,panel.id+'-tape.json');
    assert.deepEqual(tape,load(study,panel.id+'-tape.json'));
    const data=load(inputs,panel.id+'.json.gz');
    assert.equal(data.panel,panel.id);assert.equal(data.tip,panel.tip);
    assert.deepEqual(data.paths,panel.paths);
    auditReleaseWeeks(panel,data,catalog);
    const labels=rowLabels(data),summaries={};let activeRun;
    assert.equal(labels.length,panel.parents);assert.equal(protocol.informationBudget,21);
    for(const arm of protocol.arms){
      const [mode,info,dispatch,rule]=arm,key=arm.join('/');
      const name=[panel.id,mode,info,...(rule?[rule]:[]),dispatch,'joint-pair.v1'].join('-');
      const run=load(runs,name+'.json.gz');
      const score=()=>scoreTrajectory(protocol,panel,labels,tape,run,mode,info,dispatch,rule);
      summaries[key]=score();assert.equal(summaries[key].trainQueries,0);
      if(key===activeKey){
        activeRun=run;
        const first=run.records[panel.train].query;
        const receipt=first.context.pairedRead;
        const original=receipt.reservationValue;
        receipt.reservationValue=original+1e-7;
        try{assert.throws(score,{code:'ERR_ASSERTION'});}finally{receipt.reservationValue=original;}
        const second=run.records[panel.train+1].query.context.pairedRead;
        second.alreadySpent=!second.alreadySpent;
        try{assert.throws(score,{code:'ERR_ASSERTION'});}finally{second.alreadySpent=!second.alreadySpent;}
      }
    }
    const active=summaries[activeKey],arms={};
    for(const [key,s] of Object.entries(summaries)){
      assert.ok(s.queries<=protocol.informationBudget);
      const tasks=s.rows.length,actions=s.rows.filter(r=>r.actual!==null).length;
      const misses=s.rows.filter(r=>r.labels.some(Boolean)&&!r.success).length;
      const costs={reason:round(.2*tasks),wait:round(.1*tasks),verify:round(.4*tasks),inspection:round(.4*s.queries),
        action:actions,failed:round(.5*(actions-s.goals))};
      assert.equal(round(10*s.goals-Object.values(costs).reduce((a,b)=>a+b,0)-2*misses),s.net);
      arms[key]={queries:s.queries,goals:s.goals,attempts:actions,net:s.net,integrated:s.integratedNet,
        brierBeforeRead:s.priorBrier,brierAtDispatch:s.actionBrier,
        realizedAdvantage:round(active.net-s.net),integratedAdvantage:round(active.integratedNet-s.integratedNet),
        costs,missedOpportunityLoss:2*misses,cpuMs:s.cpuMs,wallMs:s.wallMs};
    }
    const pairs=auditPairs(summaries,activeRun.records.slice(panel.train));
    const selectedFixed=staticPolicies(labels,panel.train,protocol.informationBudget);
    const contrasts=Object.entries(arms).filter(([k])=>k!==activeKey);
    const gate=contrasts.every(([,s])=>s.realizedAdvantage>0&&s.integratedAdvantage>0);
    const noReadOpe=assessNoQuerySupport(activeRun.records,activeKey);
    const chosenDifferences=pairs.filter(pair=>pair.slot!==0).map(pair=>pair.slot===1?pair.firstOverSecond:-pair.firstOverSecond);
    const timing={betterWeek:chosenDifferences.filter(x=>x>0).length,tiedWeeks:chosenDifferences.filter(x=>x===0).length,
      worseWeek:chosenDifferences.filter(x=>x<0).length,neitherWeek:pairs.length-chosenDifferences.length};
    report.panels[panel.id]={arms,selectedFixed,pairs,timing,noReadOpe,registeredGatePassed:gate};
    console.log(JSON.stringify({id:panel.id,active:active.net,integrated:active.integratedNet,vsFirst:arms[firstKey].realizedAdvantage,
      vsSecond:arms[secondKey].realizedAdvantage,vsGreedy:arms[prefix].realizedAdvantage,vsReset:arms['reset/value/observed-value/paired-opportunity.v1'].realizedAdvantage,
      fixed:selectedFixed.holdoutNet,firstSlots:pairs.filter(p=>p.slot===1).length,gate}));
  }
}
const out=path.join(dir,'study-results.json');
if(process.argv.includes('--record'))fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
else {
  assert.deepEqual(report,JSON.parse(fs.readFileSync(out)));
  await import('./check-file-pair-quota.mjs');
  const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'scarce-frozen-build-'));
  try{
    const protocol=load(path.join(dir,'holdout'),'protocol.json');
    protocol.frozenBuildSha256='0'.repeat(64);
    const file=path.join(fixture,'protocol.json'),destination=path.join(fixture,'runs');
    fs.writeFileSync(file,JSON.stringify(protocol));
    const runner=fileURLToPath(new URL('./run-native-file-history.mjs',import.meta.url));
    const data=path.join(dir,'holdout','inputs',protocol.panels[0].id+'.json.gz');
    const run=spawnSync(process.execPath,[runner,file,data,destination],{encoding:'utf8',windowsHide:true});
    assert.equal(run.status,1);
    assert.match(run.stderr,/runner differs from the frozen build/);
    assert.equal(fs.existsSync(destination),false);
  }finally{fs.rmSync(fixture,{recursive:true,force:true});}
}
