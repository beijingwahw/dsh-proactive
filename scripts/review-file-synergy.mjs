import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyAction,train} from './review-file-evidence-reliability.mjs';
import {sequence} from './review-file-joint-action.mjs';
import {auditForecast,auditPrice,auditSynergy} from './evidence-synergy-oracle.mjs';
import {protocol,panel} from './file-synergy-panel.mjs';

const roles=['a','b'], map=f=>Object.fromEntries(roles.map(s=>[s,f(s)]));
const changes=map(()=>Array(32).fill(true));
const round=x=>Number(x.toFixed(6));
const net=(goals,reads,n)=>round(10.5*goals-2.2*n-.4*reads);
const target=(row,s,i)=>Number(row['eval'+s.toUpperCase()][i]);

function review(row,arm,tape,full){
  assert.equal(tape.length,36);
  let goals=0,reads=0,loss=0;
  const past=map(()=>[]);
  for(let episode=0;episode<12;episode++){
    const prior=map(s=>past[s].slice());
    const profile=auditSynergy(roles,prior);
    const masks=map(()=>''), mode=arm==='oneGroup'?'synergyMyopic':'synergy';
    let grant=1;
    for(let tick=0;tick<3;tick++){
      const i=3*episode+tick,cell=tape[i];
      const hidden=arm==='reset'?map(()=>'?'.repeat(tick)):masks;
      const forecast=auditForecast(roles,profile,hidden).validity;
      const prices=auditPrice({scopes:roles,profile,masks:hidden,changes,tick,reads:grant,draw:cell[5],
        renewal:{episode,episodes:12,mode},disableReads:['static','masked','disabled'].includes(arm)});
      const {action,read,prediction}=verifyAction(cell,'eval',i,map(s=>forecast[s]*33/34),prices.experiment.preferred);
      const requested=arm==='masked'?full[i][3]!=='-':prices.selected!=='none';
      // The independent scorer uses the same frozen quote. A rejected
      // low-availability read is deliberately recorded as no query.
      assert.equal(read,requested?(action==='a'?'b':'a'):'-');
      assert.ok(!requested||tick<2&&grant===1);
      const result=target(row,action,i);
      goals+=result;
      loss+=(prediction-result)**2;
      reads+=Number(requested);
      grant-=Number(requested);
      for(const s of roles)masks[s]+=s===action||s===read&&arm!=='masked'?target(row,s,i):'?';
    }
    if(!['frozen','reset','static'].includes(arm))for(const s of roles){
      if(arm==='shuffled'&&episode%2){
        const first=past[s].pop();
        if(first===undefined)throw Error('shuffle history underflow');
        past[s].push(first.slice(0,2)+masks[s][2],masks[s].slice(0,2)+first[2]);
      }else past[s].push(masks[s]);
    }
  }
  return {goals,reads,net:net(goals,reads,36),brier:round(loss/36)};
}
export function auditRun(row,run){
  const prior=train(row,run.training), scores={};
  assert.deepEqual(Object.keys(run.arms).sort(),[...protocol.arms].sort());
  for(const arm of protocol.arms){
    const cells=run.arms[arm];
    const {goals,reads,net,brier}=arm==='partition'
      ?sequence(row,prior,'partition',cells,'partition',true).score:review(row,arm,cells,run.arms.full);
    scores[arm]={goals,reads,net,brier,total:round(prior.trainNet+net)};
  }
  assert.equal(scores.full.reads,scores.masked.reads);
  return scores;
}
export function summarize(runs){
  const rows=[],summaries={},unique=new Set();
  for(const condition of protocol.conditions){
    const cases=[];
    for(let r=0;r<protocol.repetitions;r++)for(let j=0;j<protocol.streams;j++){
      const row=panel(condition,r,j),run=runs[rows.length];
      for(const key of ['trainA','trainB','evalA','evalB']){
        assert.ok(!unique.has(row[key]));
        unique.add(row[key]);
      }
      assert.deepEqual(run.key,[condition,r,j]);
      const scores=auditRun(row,run);
      rows.push(row);
      cases.push({scores,arms:run.arms});
    }
    const arms={},contrasts={};
    const sum=fn=>round(cases.reduce((n,x)=>n+fn(x),0));
    for(const arm of protocol.arms){
      const aggregate=k=>sum(t=>t.scores[arm][k]);
      arms[arm]={goals:aggregate('goals'),reads:aggregate('reads'),net:aggregate('net'),
        meanBrier:round(aggregate('brier')/cases.length),includingTraining:aggregate('total')};
      if(arm==='full')continue;
      const delta=cases.map(t=>round(t.scores.full.net-t.scores[arm].net));
      contrasts[arm]={net:round(arms.full.net-arms[arm].net),wins:delta.filter(x=>x>0).length,
        losses:delta.filter(x=>x<0).length,ties:delta.filter(x=>x===0).length,
        worst:Math.min(...delta),worstKey:[condition,Math.floor(delta.indexOf(Math.min(...delta))/8),delta.indexOf(Math.min(...delta))%8],
        changedTargets:sum(t=>t.arms.full.filter((c,i)=>i%3===2&&c[2]!==t.arms[arm][i][2]).length)};
    }
    summaries[condition]={arms,fullMinus:contrasts};
  }
  assert.equal(runs.length,rows.length);
  return {protocol,rows:rows.length,taskHash:createHash('sha256').update(JSON.stringify(rows)).digest('hex'),summaries};
}
