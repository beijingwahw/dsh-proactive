import {fileActionDistribution} from './file-action-sampling.js';
import {VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';
import type {RecoveryMemory} from './file-paired-recovery.js';

type Quote=ReturnType<RecoveryMemory['plan']>;
const high=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const tolerance=1e-10;
const close=(x:number,y:number)=>Number.isFinite(x)&&Math.abs(x-y)<=tolerance;

/**
 * Post-hoc advisory fork on a baseline receipt. The last action of a block
 * can be revised without another read. No continuation credit, no edits to
 * an existing admission. A new native decision is required to act on this.
 */
export function priceFinalRevision(a:Quote,changeCost=0){
  const {index,locked,joint:q}=a;
  if(!Number.isFinite(changeCost)||changeCost<0)throw Error('invalid change cost');
  if(a.version!=='paired-recovery.v1'||a.mode!=='baseline'||!Number.isInteger(index)||
     index<32||index>=96||index%4!==3||a.choice!==0||a.quote!==null||
     (locked!==0&&locked!==1)||a.first!==locked||a.action!==locked||a.reference!==locked||
     a.candidates.length!==2||a.candidates[0]!=='direct:s0'||a.candidates[1]!=='direct:s1'||
     a.probabilities.length!==2||a.probabilities[locked]!==1||a.probabilities[1-locked]!==0||
     !Array.isArray(q)||q.length!==4||!Array.from(q).every(x=>Number.isFinite(x)&&x>=0&&x<=1)||
     !close(q.reduce((s,v)=>s+v,0),1)||a.oneStep.length!==2)throw Error('invalid final admission');
  const options=[0,1].map(k=>{
    const hit=q[3]+high*q[2-k]+(1-high)*q[1+k];
    const net=(goal.benefit+goal.failedGoal)*hit-goal.maxTaskCredits;
    if(!close(a.oneStep[k].hit,hit)||!close(a.oneStep[k].net,net))throw Error('stale forecast');
    return net;
  });
  const gain=options[1-locked]-options[locked]-changeCost;
  const action=gain>tolerance?1-locked:locked;
  return {version:'final-revision.v1',index,locked,action,changeCost,gain,
    probabilities:[1-action,action],expected:options[action]-(action!==locked?changeCost:0)};
}
