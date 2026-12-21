import { fileActionDistribution, FILE_ACTION_GRID } from './file-action-sampling.js';
import { observedReadMass } from './file-dispatch-policy.js';
import type { FileChangeRecord, FileLearningMode } from './file-change-contract.js';
import type { ScopePairForecast } from '../scope-window.js';

type AgeRule = `paired-age-${'a'|'b'}${1|2}-${'first'|'second'}.v1`;
export type PairedReadRule = 'paired-opportunity.v1' | 'paired-first.v1' | 'paired-second.v1' | 'paired-random.v1' | AgeRule;
const agePattern=/^paired-age-([ab])([12])-(first|second)\.v1$/;
export function isPairedRead(rule:unknown):rule is PairedReadRule {
  return rule==='paired-opportunity.v1'||rule==='paired-first.v1'||rule==='paired-second.v1'||rule==='paired-random.v1'||
    typeof rule==='string'&&agePattern.test(rule);
}

function recentChanges(match:RegExpExecArray,scopes:readonly string[],prefix:readonly FileChangeRecord[],at:number){
  const scope=scopes[match[1]==='a'?0:1],lookback=Number(match[2]);
  const recent=prefix.slice(-lookback);
  const sources=recent.map(r=>(r.priorDecision??r.decision).id);
  const bits=recent.map(r=>{
    const {observation,verdict}=r.originalResult??r;
    if(!observation||!verdict||verdict.status==='result-missing'||
      observation.at<r.task.windowEnd||observation.at>Math.min(at,r.task.deadlineAt))return null;
    const changed=verdict.changed[scope];
    return typeof changed==='boolean'?changed:null;
  });
  const quiet=bits.length===lookback&&!bits.includes(null)?bits.every(bit=>bit===false):null;
  return {scope,lookback,whenQuiet:match[3],sources,quiet};
}

function bestRead(counts:readonly number[], scopes:readonly string[]){
  const preferred=counts[1]>counts[2]?scopes[1]:scopes[0];
  const law=fileActionDistribution(scopes,preferred);
  const cells=BigInt(law.probabilities[scopes[0]]*FILE_ACTION_GRID);
  const first=observedReadMass(counts,0,cells),second=observedReadMass(counts,1,cells);
  return second.net>first.net?{...second,scope:scopes[1]}:{...first,scope:scopes[0]};
}

function departingCell(joint:ScopePairForecast, prefix:readonly FileChangeRecord[], mode:FileLearningMode){
  if(joint.windowIds.length<32)return null;
  const oldest=prefix.find(r=>(r.priorDecision??r.decision).id+'/window'===joint.windowIds[0]);
  const bits=oldest?.verdict?.changed;
  if(!oldest||!bits||joint.scopes.some(s=>typeof bits[s]!=='boolean'))throw Error('missing verified evicted window');
  const [a,b]=joint.scopes.map(s=>Number(bits[s]));
  return mode==='shuffled'&&oldest.task.phase==='eval'?2*b+a:2*a+b;
}

/** One paid observation in two consecutive evaluation tasks. Full-window
 * verification supplies the next model update whichever task gets the read. */
export function pairPosition(prefix:readonly FileChangeRecord[],attempted:(r:FileChangeRecord)=>boolean){
  const evals=prefix.filter(r=>r.task.phase==='eval');
  const slot=evals.length%2+1;
  const previous=slot===2?evals.at(-1):undefined;
  return {slot,previousTask:previous?.task.id??null,alreadySpent:previous?attempted(previous):false};
}
type PairedReadDecision = ReturnType<typeof pairPosition> & {
  rule: PairedReadRule;
  selected: string;
  reservationValue: number | null;
  randomRead?: string;
  cadence?: ReturnType<typeof recentChanges>;
};

export function choosePairedRead(rule:PairedReadRule, joint:ScopePairForecast, prefix:readonly FileChangeRecord[], mode:FileLearningMode, position:ReturnType<typeof pairPosition>,at:number, numerator?:number):PairedReadDecision{
  const {slot,alreadySpent}=position;
  const best=bestRead(joint.counts,joint.scopes);
  if(rule==='paired-random.v1'){
    const read='inspect:'+best.scope;
    if(slot===1){
      if(numerator===undefined || !Number.isSafeInteger(numerator) || numerator<0 || numerator>=2**48)
        throw Error('paired timing requires an original uniform draw');
      return {rule,...position,reservationValue:null,randomRead:read,selected:numerator<2**47?read:'none'};
    }
    return {rule,...position,reservationValue:null,selected:alreadySpent?'none':read};
  }
  const age=agePattern.exec(rule);
  if(age){
    // A second slot only reconciles the allowance. It cannot use the newly
    // verified first window to change which slot the first decision preferred.
    const cadence=slot===1?recentChanges(age,joint.scopes,prefix,at):undefined;
    const buy=cadence?cadence.quiet===null||cadence.quiet===(cadence.whenQuiet==='first'):!alreadySpent;
    return {rule,...position,reservationValue:null,...(cadence?{cadence}:{}),
      selected:buy&&!alreadySpent?'inspect:'+best.scope:'none'};
  }
  let buy=false, reservationValue:number|null=null;
  if(rule!=='paired-opportunity.v1'){
    buy=slot===(rule==='paired-first.v1'?1:2);
  }else if(slot===2){
    buy=best.net>0n;
  }else{
    // The denominator is identical across all four one-window updates.
    // Keep the wait/buy comparison exact, including at ties.
    let future=0n, denominator=0n;
    const learns=mode==='full'||mode==='shuffled';
    const evicted=learns?departingCell(joint,prefix,mode):null;
    for(const [cell,n] of joint.counts.entries()){
      const counts=mode==='reset'?[0,0,0,0]:[...joint.counts];
      if(learns){
        if(evicted!==null)counts[evicted]--;
        const learned=mode==='shuffled'?2*(cell%2)+(cell>>1):cell;
        counts[learned]++;
      }
      const next=bestRead(counts,joint.scopes);
      future+=BigInt(2*n+1)*(next.net>0n?next.net:0n);
      denominator=BigInt(best.mass)*next.denominator;
    }
    reservationValue=Number(future)/Number(denominator);
    buy=best.net>0n&&best.net*denominator>=future*best.denominator;
  }
  return {rule,...position,reservationValue,
    selected:buy&&!alreadySpent?'inspect:'+best.scope:'none'};
}
