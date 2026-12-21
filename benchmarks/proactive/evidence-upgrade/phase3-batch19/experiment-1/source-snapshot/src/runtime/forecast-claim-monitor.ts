import {isDeepStrictEqual as equal} from 'node:util';
export interface ForecastClaimConfig {familyId:string;alpha:number;bet:number;maxEvents:number}
export interface ForecastClaimReceipt {decisionId:string;operationId:string;policyVersion:string;forecast:number;at:number;deadlineAt:number}
export interface ForecastClaimOutcome {decisionId:string;outcome:boolean;at:number;evidenceId:string}
export interface ForecastClaimEntry {receipt:ForecastClaimReceipt;missingEvidence?:string;result?:ForecastClaimOutcome;excluded?:{reason:string}}
export interface ForecastClaimSnapshot {version:'forecast-claim-monitor.v1';config:ForecastClaimConfig;entries:ForecastClaimEntry[];summary:ReturnType<ForecastClaimMonitor['diagnostics']>}
const text=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=1024&&!/[\r\n\x00-\x1f\x7f]/.test(s);
/** One serial family, one lifetime alpha allocation, no reset/cropping API.
 * H0: E[Y_t | information available BEFORE the t-th attempted action] >= p_t.
 * With frozen lambda in [0,1), product(1+lambda*(p_t-Y_t)) is a nonnegative
 * supermartingale under H0. Crossing 1/alpha rejects that conditional claim;
 * it neither identifies drift nor certifies a replacement policy's value.
 * Receipts are reserved before action. Only host-proved no-attempt reservations
 * may be excluded. Missing results block serial enrollment; never impute Y=0.
 * This guarantee is scoped to this family, not automatically across tenants,
 * recreated files, or repeated families. The host owns authentic evidence. */
export class ForecastClaimMonitor {
  private readonly config:ForecastClaimConfig;private entries:ForecastClaimEntry[]=[];
  constructor(config:ForecastClaimConfig){
    if(!config||!text(config.familyId)||!Number.isFinite(config.alpha)||config.alpha<=0||config.alpha>=1||!Number.isFinite(config.bet)||config.bet<0||config.bet>=1||!Number.isSafeInteger(config.maxEvents)||config.maxEvents<1||config.maxEvents>1024)throw new Error('invalid forecast claim family');
    this.config=Object.freeze({...config});
  }
  private find(id:string){const e=this.entries.find(e=>e.receipt.decisionId===id);if(!e)throw new Error('unknown original forecast claim receipt');return e;}
  reserve(receipt:ForecastClaimReceipt){
    if(!receipt||!text(receipt.decisionId)||!text(receipt.operationId)||!text(receipt.policyVersion)||typeof receipt.forecast!=='number'||!Number.isFinite(receipt.forecast)||receipt.forecast<0||receipt.forecast>1
      ||![receipt.at,receipt.deadlineAt].every(n=>Number.isSafeInteger(n)&&n>=0)||receipt.deadlineAt<receipt.at)throw new Error('invalid pre-action forecast claim');
    const old=this.entries.find(e=>e.receipt.decisionId===receipt.decisionId);if(old){if(!equal(old.receipt,receipt))throw new Error('forecast receipt identity conflict');return;}
    if(this.entries.some(e=>e.receipt.operationId===receipt.operationId))throw new Error('operation already enrolled in forecast family');
    const prior=this.entries.at(-1);
    if(prior&&(!prior.result&&!prior.excluded||receipt.at<Math.max(prior.receipt.at,prior.result?.at??0)))throw new Error('serial forecast family awaits original outcome');
    if(this.entries.length>=this.config.maxEvents)throw new Error('forecast family capacity reached; preserve the complete evidence and alpha allocation');
    this.entries.push({receipt:structuredClone(receipt)});
  }
  markMissing(id:string,evidence:string){const e=this.find(id);if(!text(evidence)||e.result||e.excluded)throw new Error('invalid missing-result transition');if(e.missingEvidence&&e.missingEvidence!==evidence)throw new Error('missing-result evidence conflict');e.missingEvidence=evidence;}
  observe(outcome:ForecastClaimOutcome){
    if(!outcome||typeof outcome.outcome!=='boolean'||!text(outcome.evidenceId)||!Number.isSafeInteger(outcome.at))throw new Error('verified binary outcome required');
    const e=this.find(outcome.decisionId);if(outcome.at<e.receipt.at||e.excluded)throw new Error('outcome contradicts original reservation');
    if(e.result){if(!equal(e.result,outcome))throw new Error('original forecast outcome identity conflict');return;}
    e.result=structuredClone(outcome);
  }
  excludeUnexecuted(id:string,reason:string){const e=this.find(id);if(!text(reason)||e.result||e.missingEvidence)throw new Error('attempted or verified outcome cannot be excluded');if(e.excluded&&e.excluded.reason!==reason)throw new Error('non-execution evidence conflict');e.excluded={reason};}
  diagnostics(){
    let logEValue=0,maxLogEValue=0,resolved=0,excluded=0,pending=0,missing=0,rejectedAt:number|null=null;
    for(const e of this.entries){if(e.excluded){excluded++;continue;}if(!e.result){pending++;if(e.missingEvidence)missing++;continue;}
      logEValue+=Math.log1p(this.config.bet*(e.receipt.forecast-Number(e.result.outcome)));resolved++;maxLogEValue=Math.max(maxLogEValue,logEValue);
      if(rejectedAt===null&&logEValue>=-Math.log(this.config.alpha))rejectedAt=resolved;
    }
    const value=Math.exp(logEValue),eValueRepresentation=value===0?'underflow' as const:Number.isFinite(value)?'finite' as const:'overflow' as const;
    return {familyId:this.config.familyId,alpha:this.config.alpha,bet:this.config.bet,scope:'conditional-source-forecast-claim' as const,
      status:rejectedAt!==null?'rejected' as const:missing?'unidentifiable' as const:pending?'pending' as const:'not-rejected' as const,
      logEValue,eValue:eValueRepresentation==='finite'?value:null,eValueRepresentation,maxLogEValue,resolved,excluded,pending,missing,rejectedAt,
      sourceClaimSupported:rejectedAt!==null?false:null,policyAdvantageIdentifiable:false as const,lifetimeScope:'one-persisted-family' as const};
  }
  snapshot():ForecastClaimSnapshot{return {version:'forecast-claim-monitor.v1',config:{...this.config},entries:structuredClone(this.entries),summary:this.diagnostics()};}
  /** Atomic semantic recovery. Recompute values and first rejection from the
   * retained receipts/results; no digest-only recovery or alpha reset. */
  restore(s:ForecastClaimSnapshot){
    if(!s||s.version!=='forecast-claim-monitor.v1'||!equal(s.config,this.config)||!Array.isArray(s.entries))throw new Error('incompatible forecast family snapshot');
    const candidate=new ForecastClaimMonitor(this.config);
    for(const e of s.entries){candidate.reserve(e.receipt);if(e.missingEvidence!==undefined)candidate.markMissing(e.receipt.decisionId,e.missingEvidence);if(e.result)candidate.observe(e.result);if(e.excluded)candidate.excludeUnexecuted(e.receipt.decisionId,e.excluded.reason);}
    if(!equal(candidate.snapshot(),s))throw new Error('forecast family state contradicts original evidence');
    this.entries=candidate.entries;
  }
}
