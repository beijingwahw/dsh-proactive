import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Policy} from './policy-types.js';

export interface GoalEvidenceMetric {id:string;unit:string;aggregation:'sum-per-fixed-suite';negativeValue:string}
export interface GoalEvidenceVerdict {
  evidenceId:string;phase:'admission'|'promotion';status:'accepted'|'rejected'|'unidentifiable';
  candidateFingerprint:string;baselineFingerprint:string;metric:GoalEvidenceMetric;
  /** This gate makes a finite acceptance-suite claim, never a population/OPE certificate. */
  scope:'fixed-task-suite';evidenceDigest:string;reason:string;
  window:{start:number;end:number};decisionIds:string[];budgetVerified:boolean;
  comparison?:{candidate:number;baseline:number;difference:number;minimum:number};
}
/** Trusted host verifier. It must independently read the fixed tasks, original
 * decisions and result evidence; an agent-supplied aggregate is not this port. */
export interface GoalEvidenceProvider {
  metric:GoalEvidenceMetric;
  evaluate(candidate:Policy,baseline:Policy,phase:GoalEvidenceVerdict['phase']):GoalEvidenceVerdict;
  revalidate(verdict:GoalEvidenceVerdict,candidate:Policy,baseline:Policy):boolean;
}
export interface GoalEvidenceAudit {
  sequence:number;at:number;candidate:Policy;baseline:Policy;verdict:GoalEvidenceVerdict;
}
function stable(x:unknown):unknown{if(Array.isArray(x))return x.map(stable);if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));return x;}
export function goalPolicyFingerprint(policy:Policy):string {
  return createHash('sha256').update(JSON.stringify(stable({id:policy.id,version:policy.version,type:policy.type,params:policy.params}))).digest('hex');
}
export function validateGoalEvidence(v:GoalEvidenceVerdict,candidate:Policy,baseline:Policy,metric:GoalEvidenceMetric):void {
  const fail=()=>{throw new Error('invalid independent goal evidence');};
  if(!v||typeof v!=='object'||typeof v.evidenceId!=='string'||!v.evidenceId||v.evidenceId.length>256||!['admission','promotion'].includes(v.phase)
    ||!['accepted','rejected','unidentifiable'].includes(v.status)||v.scope!=='fixed-task-suite'||!isDeepStrictEqual(v.metric,metric)
    ||v.candidateFingerprint!==goalPolicyFingerprint(candidate)||v.baselineFingerprint!==goalPolicyFingerprint(baseline)
    ||!/^[a-f0-9]{64}$/.test(v.evidenceDigest)||typeof v.reason!=='string'||!v.reason||v.reason.length>4096||typeof v.budgetVerified!=='boolean'
    ||!v.window||!Number.isSafeInteger(v.window.start)||v.window.start<0||!Number.isSafeInteger(v.window.end)||v.window.end<v.window.start
    ||!Array.isArray(v.decisionIds)||v.decisionIds.length>4096||new Set(v.decisionIds).size!==v.decisionIds.length
    ||v.decisionIds.some(id=>typeof id!=='string'||!id||id.length>256))fail();
  if(v.status==='unidentifiable'){if(v.comparison!==undefined)fail();return;}
  const c=v.comparison;if(!c||Object.keys(c).sort().join(',')!=='baseline,candidate,difference,minimum'||Object.values(c).some(n=>typeof n!=='number'||!Number.isFinite(n))||c.minimum<0||Math.abs(c.difference-(c.candidate-c.baseline))>1e-8||!v.decisionIds.length)fail();
  // Rounding tolerance only checks that the reported numbers are consistent.
  // Crossing the admission threshold requires the underlying scores to do so.
  if(v.status==='accepted' && (!v.budgetVerified || !(c!.difference>c!.minimum) ||
      !(c!.candidate - c!.baseline > c!.minimum))) fail();
}
