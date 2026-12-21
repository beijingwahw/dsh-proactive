import type {ScopeWindowEvidence} from '../scope-window.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as cost} from './file-change-contract.js';
import {coupledBranch,coupledMarginal,projectCoupled} from './file-coupled-belief.js';
import {FILE_TASK_DISCOUNTS} from './file-task-discounts.js';
import type {FileTaskMemorySnapshot} from './file-task-memory.js';

const net=(p:number)=>cost.benefit*p-cost.reasoning-1000*cost.waitPerMs-cost.action-cost.verification-cost.failedGoal*(1-p);

// Update the pre-execution forecast only. Settlement must still verify the
// exact revision before using the label in a persistent posterior.
export function conditionedPeer(prior:CounterfactualDecisionReceipt,scope:string,valid:boolean){
  const belief=prior.context.conditionalEvidence as FileTaskMemorySnapshot;
  if(belief.version!=='coupled-task-evidence.v1'||!belief.scopes.includes(scope))throw Error('invalid observed scope');
  const i=belief.scopes.indexOf(scope),mask=2>>i;
  const branch=coupledBranch(belief.mass,mask,valid?mask:0);
  if(!branch)throw Error('impossible inspection');
  const peer=belief.scopes[1-i];
  return {[peer]:(prior.context.rawPredictions as Record<string,number>)[peer]*coupledMarginal(branch.mass,1-i)};
}

/** Quote only the next decision. The query policy integrates over the
 * current action distribution and never consults its precommitted draw.
 * In every observation branch score BOTH policies against the same world.
 * Neither continuation buys another inspection. */
export function chooseLockedSuccessor(d:CounterfactualDecisionReceipt,history:readonly ScopeWindowEvidence[],
  tasks:number,remaining:number,policy:string){
  const belief=d.context.conditionalEvidence as FileTaskMemorySnapshot;
  if(belief?.version!=='coupled-task-evidence.v1'||!d.behaviorProbabilities||!['value','none','always'].includes(policy))
    throw Error('missing coupled decision evidence');
  const {scopes,mass}=belief;
  const keep=FILE_TASK_DISCOUNTS[belief.halfLifeTasks-1];
  const change=d.context.rawPredictions as Record<string,number>;
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const lockedGoal=scopes.reduce((p,s)=>p+d.behaviorProbabilities![s]*d.predictions[s]!,0);
  const predictions=Object.fromEntries(keys.map(k=>[k,lockedGoal]));
  const predictedGain=Object.fromEntries(keys.map(k=>[k,k==='none'?0:-FILE_INFORMATION_COST]));
  // Stress only the *world*, keeping both deployed policies fixed. In the
  // alternative world a common shock inverts both successor validity bits.
  // The break-even weight describes sensitivity, not a confidence bound.
  const reversalGain={...predictedGain};
  const breakEvenReversal:Record<string,number|null>={};
  const changes:Record<string,number>={}, extraLabel:Record<string,number>={};
  const available=tasks>1&&remaining>0;
  if(available && d.context.mode==='full'){
    const past=history.filter(r=>r.context==='file-task/1000'&&r.windowEnd-r.windowStart===1000&&r.observedAt<=d.at)
      .sort((a,b)=>a.windowEnd-b.windowEnd||a.observedAt-b.observedAt||a.id.localeCompare(b.id));
    const recent=scopes.map(s=>past.filter(r=>Object.hasOwn(r.changes,s)).slice(-31).map(r=>r.changes[s]));
    const laws=scopes.map(s=>fileActionDistribution(scopes,s).probabilities);
    for(const [i,s] of scopes.entries()){
      const key=keys[1+i], other=1-i;
      // Only a changed, unchosen revision can add a new label.
      extraLabel[key]=d.behaviorProbabilities[scopes[other]]*change[s];
      changes[key]=0;
      const queryBit=2>>i, actionBit=2>>other;
      for(let bits=0;bits<4;bits++){
        if(!(bits&queryBit))continue;
        const weight=extraLabel[key]*((bits&actionBit)?change[scopes[other]]:1-change[scopes[other]]);
        const nextChange=recent.map((rows,k)=>(1+rows.filter(Boolean).length+Number(!!(bits&(2>>k))))/(3+rows.length));
        const forecast=(posterior:number[])=>{
          const next=projectCoupled(posterior,keep);
          return nextChange.map((c,k)=>net(c*coupledMarginal(next,k)));
        };
        for(let labels=0;labels<4;labels++){
          const informed=coupledBranch(mass,bits,labels);
          if(!informed)continue;
          const blind=coupledBranch(mass,bits&actionBit,labels&actionBit)!;
          const values=forecast(informed.mass),base=forecast(blind.mass);
          const after=Number(values[1]>values[0]),before=Number(base[1]>base[0]);
          if(after===before)continue;
          const p=weight*informed.probability;
          changes[key]+=p;
          const shift=p*(laws[after][scopes[0]]-laws[before][scopes[0]]);
          predictedGain[key]+=shift*(values[0]-values[1]);
          // net(c*p) + net(c*(1-p)) = net(c) + net(0).
          reversalGain[key]+=shift*(net(nextChange[0])-net(nextChange[1])-(values[0]-values[1]));
        }
      }
      const gain=predictedGain[key],stress=reversalGain[key];
      breakEvenReversal[key]=gain>0&&stress<=0?gain/(gain-stress):null;
    }
  }
  const best=predictedGain[keys[2]]>predictedGain[keys[1]]?keys[2]:keys[1];
  const selected=available&&(policy==='always'||policy==='value'&&predictedGain[best]>0)?best:'none';
  const probabilities=Object.fromEntries(keys.map(k=>[k,Number(k===selected)]));
  return {predictions,predictedGain,probabilities,selected,plan:{
    version:'locked-successor.v1' as const,remainingTasks:tasks,remainingReads:remaining,
    horizon:tasks>1?2:1,extraLabelProbability:extraLabel,preferenceChangeProbability:changes,
    ...(available&&d.context.mode==='full'?{sensitivity:{scenario:'invert-both-successor-labels.v1',reversalGain,breakEvenReversal}}:{}),
    currentActionGain:0,continuationReads:0,verifiedReturn:false
  }};
}
