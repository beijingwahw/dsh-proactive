import {sampleFileAction} from '../src/runtime/file-action-sampling.ts';
import {planHorizon} from '../src/runtime/file-evidence-horizon.ts';
import {synergyForecast,fitSynergy} from '../src/runtime/file-evidence-synergy.ts';
import {investmentDraw} from './file-investment-score.mjs';
import {collect,evaluate} from './simulate-file-joint-action.mjs';
import {protocol,panel} from './file-synergy-panel.mjs';

const scopes=['a','b'], by=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
const changes=by(()=>Array(32).fill(true)),belief=by(()=>1);

// Observations are released only after the locked action and peer request.
export function simulateArm(observe,arm,schedule){
  const past=by(()=>[]),tape=[];
  const mode=arm==='oneGroup'?'synergyMyopic':'synergy';
  const disableReads=['static','disabled','masked'].includes(arm);
  for(let episode=0;episode<12;episode++){
    const profile=fitSynergy(scopes,past);
    const masks=by(()=>'');
    let reads=1;
    for(let tick=0;tick<3;tick++){
      const i=tape.length,draw=investmentDraw('eval-'+i,'action');
      const {validity}=synergyForecast(scopes,profile,masks);
      const offer=planHorizon({scopes,changes,masks,profile,reads,draw,tick,remaining:3-tick,
        disableReads,renewal:{mode,episode,episodes:12,belief}});
      const {chosen,probabilities}=sampleFileAction(scopes,offer.experiment.preferred,draw);
      const request=arm==='masked'?schedule[i]:offer.selected!=='none';
      const query=request?(chosen==='a'?'b':'a'):'-';
      tape.push([33/34*validity.a,33/34*validity.b,chosen,query,probabilities.a,draw]);
      if(request)reads--;
      for(const s of scopes){
        const visible=s===chosen||query===s&&arm!=='masked';
        masks[s]+=visible&&arm!=='reset'?Number(observe('eval',i,s)):'?';
      }
    }
    if(arm==='static'||arm==='reset'||arm==='frozen')continue;
    for(const s of scopes){
      if(arm==='shuffled'&&episode%2){
        const first=past[s].pop();
        past[s].push(first.slice(0,2)+masks[s][2],masks[s].slice(0,2)+first[2]);
      }else past[s].push(masks[s]);
    }
  }
  return tape;
}
export function runPanel(){
  const runs=[];
  for(const condition of protocol.conditions)for(let r=0;r<protocol.repetitions;r++)for(let j=0;j<protocol.streams;j++){
    const row=panel(condition,r,j);
    const observe=(phase,i,s)=>row[phase+s.toUpperCase()][i]==='1';
    const {tape:training,labels}=collect(observe),arms={};
    for(const arm of protocol.arms)arms[arm]=arm==='partition'?evaluate(observe,labels,'partition','partition',true):
      simulateArm(observe,arm,arm==='masked'?arms.full.map(c=>c[3]!=='-'):undefined);
    runs.push({key:[condition,r,j],training,arms});
  }
  return runs;
}
