import type {FileFiniteEvidenceEvent} from './file-finite-evidence.js';
export interface FileFiniteFeedbackDraw {version:'file-finite-feedback-draw.v1';method:'crypto-uniform-48'|'host-uniform-48.v1';sourceId?:string;numerator:number}
export interface FileFiniteFeedbackTrace {targetDecisionId:string;draw:FileFiniteFeedbackDraw;borrowedTargetDecisionId:string|null;selectionProbability:number|null;label:boolean|null;kind:'synthetic-resampled-goal'|'no-prior-goal'|'missing-current-goal'}
const grid=2n**48n;
export function readFileFiniteFeedbackDraw(value:unknown):FileFiniteFeedbackDraw{
  const d=value as FileFiniteFeedbackDraw,host=d?.method==='host-uniform-48.v1';
  if(!d||Object.keys(d).sort().join(',')!==(host?'method,numerator,sourceId,version':'method,numerator,version')||d.version!=='file-finite-feedback-draw.v1'
    ||!['crypto-uniform-48','host-uniform-48.v1'].includes(d.method)||host&&(typeof d.sourceId!=='string'||!/^[a-zA-Z0-9._/-]{1,128}$/.test(d.sourceId))
    ||!Number.isSafeInteger(d.numerator)||d.numerator<0||d.numerator>=Number(grid))throw Error('finite feedback: missing or invalid original independent draw');
  return {...d};
}
export function fileFiniteFeedbackBank(events:readonly FileFiniteEvidenceEvent[],context:string){return events.filter(e=>e.context===context&&typeof e.goal.outcome==='boolean');}
/** Exact floor(draw*N/grid) law; no draw shares bits with action selection. */
export function fileFiniteFeedbackLaw(bank:readonly FileFiniteEvidenceEvent[]){
  if(!bank.length)return [{label:null,probability:1}];let positive=0n;const n=BigInt(bank.length),ceil=(x:bigint)=>(x+n-1n)/n;
  for(let i=0;i<bank.length;i++)if(bank[i].goal.outcome)positive+=ceil(BigInt(i+1)*grid)-ceil(BigInt(i)*grid);
  return [{label:false,probability:Number(grid-positive)/Number(grid)},{label:true,probability:Number(positive)/Number(grid)}].filter(x=>x.probability>0);
}
export function fileFiniteFeedbackTrace(events:readonly FileFiniteEvidenceEvent[],event:FileFiniteEvidenceEvent,original:unknown):FileFiniteFeedbackTrace{
  const draw=readFileFiniteFeedbackDraw(original),bank=fileFiniteFeedbackBank(events,event.context),index=bank.length&&event.goal.outcome!==null?Number(BigInt(draw.numerator)*BigInt(bank.length)/grid):-1,chosen=bank[index];
  const n=BigInt(bank.length||1),ceil=(x:bigint)=>(x+n-1n)/n,selectionProbability=chosen?Number(ceil(BigInt(index+1)*grid)-ceil(BigInt(index)*grid))/Number(grid):null;
  return {targetDecisionId:event.targetDecisionId,draw,borrowedTargetDecisionId:chosen?.targetDecisionId??null,selectionProbability,label:chosen?.goal.outcome??null,kind:chosen?'synthetic-resampled-goal':event.goal.outcome===null?'missing-current-goal':'no-prior-goal'};
}
