import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST as cost,VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';
import {outcomeSupport,signalMask} from './file-inspection-support.js';
import type {TransitionMemory} from './file-inspection-transition.js';
import type {TransitionPrior} from './file-inspection-transition-trial.js';

const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const unit=(H-L)*(goal.benefit+goal.failedGoal);
const prefer=(q:number[])=>Number(q[1]>q[2]+1e-12);
const outcomes=[0,1,2,3];
const visible=[0,1].flatMap(role=>[false,true].map(hit=>({
  role,hit,mask:signalMask({role,hit,disclosed:null}),
})));
type Prior=Pick<TransitionPrior,'cells'|'chains'>;

// Counterfactual reference filters. The price model can see an extra bit,
// but direct dispatch always advances on the same coarsened feedback.
function advance(mass:number[][],prior:Prior,mask:number){
  const n=prior.cells.length;
  if(mass.length!==2*n||prior.chains.length!==n)throw Error('inconsistent transition prior');
  let norm=0;
  const next=mass.map((row,k)=>{
    const q=[0,0,0,0];
    for(const z of outcomes)if(mask&(1<<z)){
      norm+=row[z];
      const kernel=k<n?prior.cells[k]:prior.chains[k-n][z];
      for(const y of outcomes)q[y]+=row[z]*kernel[y];
    }
    return q;
  });
  if(!(norm>0))throw Error('unreachable reference branch');
  const law=[0,0,0,0];
  for(const row of next)for(const z of outcomes){
    row[z]/=norm;
    law[z]+=row[z];
  }
  return {mass:next,first:prefer(law)};
}

function moments(seq:number[],first:number,weight:number,law=outcomeSupport(seq).law){
  const z=1+first;
  const mu=law[z];
  // E[p_z^2 | D] = P(z | D) P(z | D,z). No Bernoulli outcome noise.
  const second=mu*outcomeSupport([...seq,1<<z]).law[z];
  return {weight,m1:weight*mu,m2:weight*second};
}

/** Two optional purchases separated by one free outcome. Valuation uses
 * an exchangeable price model and a separate temporal dispatch policy.
 * The risk deduction is a preference, not a confidence interval. */
export function forecastInspection(seq:number[],prior:Prior,state:TransitionMemory,risk:0|1,future:boolean){
  if((risk!==0&&risk!==1)||typeof future!=='boolean'||seq.length>(future?93:95))
    throw Error('invalid inspection horizon');
  const first=prefer(state.project().map(row=>row.reduce((a,b)=>a+b,0)));
  const q=outcomeSupport(seq).law;
  function evaluate({weight,m1,m2}:ReturnType<typeof moments>){
    const mean=unit*m1-cost*weight;
    const sd=unit*Math.sqrt(Math.max(0,weight*m2-m1*m1));
    const score=mean-risk*sd;
    return {mean,sd,score,value:Math.max(0,score),buy:score>1e-10*weight};
  }
  const now=evaluate(moments(seq,first,1,q));
  let bonus=0,switchProbability=0,meanContrast=0;
  if(future){
    const mass=state.snapshot();
    const after=outcomes.map(z=>outcomeSupport([...seq,1<<z]).law);
    for(const a of visible){
      // Integrate only refinements. All unchanged dispatch bins cancel.
      const reveal=a.role!==first?1-H:a.hit?0:H-L;
      if(!reveal)continue;
      const mid=advance(mass,prior,a.mask);
      for(const b of visible){
        const terminal=advance(mid.mass,prior,b.mask).first;
        const dispatch=b.role===mid.first?H:1-H;
        const pieces=outcomes.filter(z=>a.mask&(1<<z)).map(z=>{
          const likelihood=after[z].reduce((p,v,y)=>p+(b.mask&(1<<y)?v:0),0);
          return moments([...seq,1<<z,b.mask],terminal,reveal*dispatch*q[z]*likelihood);
        });
        // Merge raw moments before taking the blind standard deviation.
        const blind=evaluate(pieces.reduce((x,y)=>({
          weight:x.weight+y.weight,m1:x.m1+y.m1,m2:x.m2+y.m2,
        })));
        let delta=-blind.value;
        for(const part of pieces){
          const detail=evaluate(part);
          delta+=detail.value;
          if(blind.buy!==detail.buy){
            switchProbability+=part.weight;
            meanContrast+=detail.buy?detail.mean:-detail.mean;
          }
        }
        if(delta< -1e-9||!Number.isFinite(delta))throw Error('invalid refinement value');
        bonus+=Math.max(0,delta);
      }
    }
  }
  return {risk,future,deviation:now.sd,current:now.score,bonus,switchProbability,meanContrast,total:now.score+bonus};
}
