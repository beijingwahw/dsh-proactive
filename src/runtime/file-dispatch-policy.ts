import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST, FILE_MISSED_CHANGE_COST } from './file-change-contract.js';
import { FILE_ACTION_GRID, fileActionDistribution } from './file-action-sampling.js';
import { conditionFileInspection, type FileInformationPolicy } from './file-information-policy.js';
import type { ScopePairForecast } from '../scope-window.js';

export type FileDispatchPolicy = 'value' | 'execute' | 'skip' | 'observed-value';
export const FILE_SKIP_REASON = 'optional-file-dispatch.v1/skip';

// Skip loses the opportunity fee when either file changed. A successful
// dispatch avoids that loss; an unsuccessful one pays the same loss as skip.
function increment(p:number) {
  return p*(tariff.benefit+tariff.failedGoal+FILE_MISSED_CHANGE_COST)-tariff.failedGoal-tariff.action;
}
function execute(policy:FileDispatchPolicy, p:number) {
  return policy==='execute' || (policy==='value' || policy==='observed-value') && increment(p)>0;
}
export function fileDispatchReceipt(policy:FileDispatchPolicy, predictions:Record<string,number>, law:Record<string,number>, proposed:string) {
  const probabilities:Record<string,number>={skip:0}, gains:Record<string,number>={};
  for(const scope of Object.keys(predictions)){
    const p=predictions[scope]!;
    gains[scope]=increment(p);
    const use=execute(policy,p);
    probabilities['execute:'+scope]=use?law[scope]!:0;
    if(!use)probabilities.skip!+=law[scope]!;
  }
  return {version:'optional-file-dispatch.v1' as const,policy,proposed,incrementOverSkip:gains,probabilities,
    selected:execute(policy,predictions[proposed]!)?'execute:'+proposed:'skip'};
}

/** Terminal scope policy after one paid exact read of a native two-file window. */
export function observedFileChoice(scopes:readonly string[], predictions:Record<string,number>){
  const [first,second]=scopes;
  if(scopes.length!==2||first===second||scopes.some(scope=>!Number.isFinite(predictions[scope])||predictions[scope]<0||predictions[scope]>1))
    throw Error('observed file choice requires two valid scope predictions');
  const chosen=predictions[second]>predictions[first]?second:first;
  const probabilities={[first]:Number(chosen===first),[second]:Number(chosen===second)};
  const thresholds={[first]:probabilities[first]*FILE_ACTION_GRID,[second]:FILE_ACTION_GRID};
  return {chosen,probabilities,predictions:{...predictions},
    actionDistribution:{version:'observed-best-48.v1' as const,grid:FILE_ACTION_GRID,preferred:chosen,thresholds}};
}

// Condition once on a negative read. A positive read always dispatches that
// file. Sum posterior cell masses before division so equally valuable reads
// produce the same value regardless of their marginal probabilities.
function observedReadValue(prior:Record<string,number>, law:Record<string,number>, joint:ScopePairForecast, scope:string) {
  conditionFileInspection(prior, scope, false, joint);
  const first=joint.scopes[0];
  const value=observedReadMass(joint.counts,scope===first?0:1,BigInt(law[first]*FILE_ACTION_GRID));
  return {success:value.hits/value.mass,gain:Number(value.net)/Number(value.denominator)};
}

/** Exact net value above the original no-read lottery for a two-file posterior. */
export function observedReadMass(counts:readonly number[], index:0|1, firstCells:bigint) {
  const [neither,secondOnly,firstOnly,both]=counts;
  const mass=2*(neither+secondOnly+firstOnly+both+2);
  const only=index===0?firstOnly:secondOnly, other=index===0?secondOnly:firstOnly;
  const win=10*increment(1), loss=10*increment(0);
  const utility=(hits:number,failures:number)=>win*hits+loss*failures;
  const tryOther=utility(2*other+1,2*neither+1)>0;
  const hits=2*(only+both+1)+(tryOther?2*other+1:0);
  const grid=BigInt(FILE_ACTION_GRID);
  const value=utility(hits,tryOther?2*neither+1:0)-mass*(10*FILE_INFORMATION_COST);
  let net=BigInt(value)*grid;
  for(const [changed,cells] of [[2*(firstOnly+both+1),firstCells],[2*(secondOnly+both+1),grid-firstCells]] as const){
    // A no-read branch may choose skip, whose payoff is zero. Keep the
    // baseline as the best of dispatch and skip rather than treating a
    // negative dispatch payoff as an obligatory loss.
    net-=BigInt(Math.max(0,utility(changed,mass-changed)))*cells;
  }
  return {hits,mass,net,denominator:BigInt(10*mass)*grid};
}

/** Marginalize the original action lottery and both possible readings. Gains
 * are in work credits; forecasts separately predict a verified file capture
 * assuming timely inspection, execution and verification of the same bytes. */
export function chooseOptionalInformation(prior:Record<string,number>, law:Record<string,number>, joint:ScopePairForecast,
    policy:FileDispatchPolicy, mode:FileInformationPolicy, draw:number|undefined, exhausted:boolean) {
  const scopes=joint.scopes;
  function evaluate(ps:Record<string,number>,probabilities:Record<string,number>){
    let success=0,netOverSkip=0;
    for(const scope of scopes){
      if(!execute(policy,ps[scope]!))continue;
      success+=probabilities[scope]!*ps[scope]!;
      netOverSkip+=probabilities[scope]!*increment(ps[scope]!);
    }
    return {success,netOverSkip};
  }
  const without=evaluate(prior,law);
  const predictions:Record<string,number>={none:without.success},predictedGain:Record<string,number>={none:0};
  if(!exhausted)for(const scope of scopes){
    if(policy==='observed-value'){
      const observed=observedReadValue(prior,law,joint,scope);
      predictions['inspect:'+scope]=observed.success;
      predictedGain['inspect:'+scope]=observed.gain;
      continue;
    }
    let success=0,net=0;
    for(const changed of [false,true]){
      const ps=conditionFileInspection(prior,scope,changed,joint);
      const best=scopes.reduce((a,b)=>ps[b]!>ps[a]!?b:a);
      const afterLaw=fileActionDistribution(scopes,best);
      const after=evaluate(ps,afterLaw.probabilities);
      const weight=changed?prior[scope]!:1-prior[scope]!;
      success+=weight*after.success;net+=weight*after.netOverSkip;
    }
    predictions['inspect:'+scope]=success;predictedGain['inspect:'+scope]=net-without.netOverSkip-FILE_INFORMATION_COST;
  }
  const keys=Object.keys(predictions);
  const best=exhausted?'none':keys.slice(1).reduce((a,b)=>predictedGain[b]!>predictedGain[a]!?b:a);
  const random=mode==='randomized'&&!exhausted;
  if(random && !(typeof draw==='number' && draw>=0 && draw<1))throw Error('missing original inspection draw');
  const selected=mode==='none'||mode==='value'&&predictedGain[best]!<=0||random&&draw!<.5?'none':best;
  const probabilities=Object.fromEntries(keys.map(k=>[k,random?Number(k==='none'||k===best)/2:Number(k===selected)]));
  return {selected,predictions,predictedGain,probabilities};
}
