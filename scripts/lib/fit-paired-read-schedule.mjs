import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {scoreTrajectory,rowLabels} from '../score-optional-native-dispatch.mjs';
import {auditReleaseWeeks} from './audit-release-week-index.mjs';

export const evidence=fileURLToPath(new URL('../../benchmarks/proactive/evidence-upgrade/',import.meta.url));
export const study=path.join(evidence,'phase3-batch76');
export const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const read=file=>JSON.parse(file.endsWith('.gz')?gunzipSync(fs.readFileSync(file)):fs.readFileSync(file));
export const round=x=>Number(x.toFixed(6));
export function readArm(directory,panel,arm){
  const [mode,information,dispatch,rule]=arm;
  return read(path.join(directory,'runs',[panel.id,mode,information,rule,dispatch,'joint-pair.v1'].filter(Boolean).join('-')+'.json.gz'));
}
function firstSlot(rule,previous){
  if(rule==='paired-first.v1')return true;
  if(rule==='paired-second.v1')return false;
  const [,scope,n,when]=/^paired-age-([ab])([12])-(first|second)\.v1$/.exec(rule);
  const last=previous.slice(-Number(n));
  return last.length<Number(n)||last.every(row=>!row.labels[scope==='a'?0:1])===(when==='first');
}

// Only fixed, actually executed first/second schedules from earlier packages
// enter the fit. Their common fully verified windows make outcomes comparable.
export function fitSchedules(registration){
  const candidates=registration.candidateOrder;
  assert.equal(new Set(candidates).size,10);
  const totals=candidates.map(rule=>({rule,realized:0,integrated:0,firstSlots:0}));
  const trainPairs=[];
  const sourceDirs=[
    ['development','phase3-batch72/inputs'],['transfer','phase3-batch74/transfer/inputs'],['holdout','phase3-batch75/holdout/inputs'],
  ];
  for(const [k,[split,relative]] of sourceDirs.entries()){
    const folder=path.join(evidence,'phase3-batch75',split), inputs=path.join(evidence,relative);
    const protocol=read(path.join(folder,'protocol.json'));
    const panel=protocol.panels.find(p=>p.id===registration.fitPanels[k]);
    assert.ok(panel&&panel.last<=registration.fitLast);
    const input=path.join(inputs,panel.id+'.json.gz'), data=read(input);
    auditReleaseWeeks(panel,data,read(path.join(inputs,'release-catalog.json.gz')));
    const labels=rowLabels(data),tape=read(path.join(folder,panel.id+'-tape.json'));
    const schedules=['paired-first.v1','paired-second.v1'].map(rule=>{
      const arm=['full','value','observed-value',rule];
      return scoreTrajectory(protocol,panel,labels,tape,readArm(folder,panel,arm),...arm);
    });
    const pairs=[];
    for(let i=0;i<schedules[0].rows.length;i+=2){
      const start=panel.train+i,previous=labels.slice(Math.max(0,start-2),start);
      const outcomes=schedules.map(s=>{
        const [a,b]=s.rows.slice(i,i+2);
        assert.equal(a.id,labels[start].id);assert.equal(b.id,labels[start+1].id);
        return {realized:round(a.actualNet+b.actualNet),integrated:round(a.expectedNet+b.expectedNet)};
      });
      pairs.push({tasks:[labels[start].id,labels[start+1].id],prior:previous.map(({id,labels})=>({id,labels})),outcomes});
      for(const entry of totals){
        const first=firstSlot(entry.rule,previous),outcome=outcomes[first?0:1];
        entry.realized+=outcome.realized;entry.integrated+=outcome.integrated;entry.firstSlots+=Number(first);
      }
    }
    trainPairs.push({panel:panel.id,inputSha256:sha(input),pairs});
  }
  for(const entry of totals){entry.realized=round(entry.realized);entry.integrated=round(entry.integrated);}
  const winner=totals.reduce((a,b)=>b.integrated>a.integrated?b:a);
  return {version:'verified-pair-schedule-fit.v1',registrationSha256:sha(path.join(study,'registration.json')),
    selected:winner.rule,candidates:totals,trainPairs};
}
