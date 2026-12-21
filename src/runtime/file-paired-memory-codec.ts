import { fileActionDistribution, FILE_ACTION_GRID, validateFileActionDraw } from './file-action-sampling.js';
import type { PairMass } from './file-paired-switch.js';
import { RetentionFilter } from './file-paired-retention.js';

type Side=0|1;
type Labels=[boolean|null,boolean|null];
/** Sanitized view after trusted native verification. This does not grant
 * access to the inspection, response flags, action scores or preferences.
 * Original domain journals are still required for recovery. */
export interface VerifiedActionView {
  first:Side;
  picked:Side;
  hit:boolean;
  numerator:number;
  paid:boolean;
}
const keep=fileActionDistribution(['a','b'],'a').probabilities.a*FILE_ACTION_GRID;
const redirect=fileActionDistribution(['a','b'],'b').probabilities.a*FILE_ACTION_GRID;
function route(a:VerifiedActionView,used:number){
  validateFileActionDraw(a.numerator);
  if((a.first!==0&&a.first!==1)||(a.picked!==0&&a.picked!==1)||
     typeof a.paid!=='boolean'||typeof a.hit!=='boolean')throw Error('invalid verified action view');
  // Enumerate all inspection outcomes compatible with the action view.
  const support=[false,true].filter(y=>{
    if(a.first===a.picked&&a.hit!==y)return false;
    const same=a.numerator<(!a.paid||y?keep:redirect);
    return same===(a.first===a.picked);
  });
  if(!support.length)throw Error('inconsistent action view');
  if(!a.paid||a.first===a.picked)return 'action';
  if(support.length===1){
    if(support[0])throw Error('unsupported selection law');
    return 'decoded';
  }
  return used<4?'write':'omit';
}
function checkSchedule(actions:readonly VerifiedActionView[]){
  if(actions.length!==64)throw Error('expected complete evaluation series');
  for(let i=0;i<64;i++){
    if(!actions[i]||actions[i].paid!==(i%4===0))throw Error('invalid inspection schedule');
  }
}

/** Four payload bits, low bit first. The action view determines position,
 * count and overflow. Request only a label which cannot be decoded.
 * Read through the verified local ledger. Never call a remote tool here. */
export function packMemoryBits(actions:readonly VerifiedActionView[],lookup:(day:number)=>boolean){
  checkSchedule(actions);
  let bits=0,used=0;
  for(const [i,a] of actions.entries()){
    if(route(a,used)!=='write')continue;
    const bit=lookup(i);
    if(typeof bit!=='boolean')throw Error('unverified supplementary bit');
    bits|=Number(bit)<<used++;
  }
  return bits;
}

/** Offline replay from a trusted training checkpoint and action views.
 * No model output from the producer can enter the decoder. This codec
 * has no authentication. The caller must bind all inputs to the same
 * authorized and verified series. */
export function replayMemoryBits(weights:number[],actions:readonly VerifiedActionView[],bits:number){
  checkSchedule(actions);
  if(!Number.isInteger(bits)||bits<0||bits>15)throw Error('invalid memory payload');
  const training:PairMass[]=[];
  for(const x of [.1,.3,.5,.7,.9])for(const y of [.1,.3,.5,.7,.9]){
    for(const edge of [Math.max(0,x+y-1),x*y,Math.min(x,y)]){
      const z=x*y+.75*(edge-x*y);
      training.push([1-x-y+z,y-z,x-z,z]);
    }
  }
  const model=new RetentionFilter('adapt',training,weights);
  let used=0;
  const omitted:number[]=[];
  const initial=(j:number)=>training.reduce((v,q,k)=>v+weights[k]*q[j],0);
  const prior=initial(1)-initial(2);
  const steps=actions.map((a,i)=>{
    // The handoff checkpoint stores the training vector directly.
    // Summing seven equal components would introduce extra rounding.
    const before=i===0?weights.slice():model.weights();
    const {joint,probabilities,forecasts,preferred}=model.plan(Number(prior>1e-12),null);
    if(!a.paid&&a.first!==preferred)throw Error('order disagrees with decoded history');
    const labels:Labels=[null,null];
    labels[a.picked]=a.hit;
    switch(route(a,used)){
      case 'write':labels[a.first]=!!(bits&(1<<used++));break;
      case 'decoded':labels[a.first]=false;break;
      case 'omit':omitted.push(i);break;
    }
    const retained=model.observe(labels);
    return {before,labels,retained,joint,probabilities,forecasts};
  });
  if(bits>>used)throw Error('noncanonical memory payload');
  return {steps,used,omitted,model:model.snapshot()};
}
