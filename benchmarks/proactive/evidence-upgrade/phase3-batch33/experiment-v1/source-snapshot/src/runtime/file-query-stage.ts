import {isDeepStrictEqual as equal} from 'node:util';
export type FileEvidenceMarginal='query-stage.v1'|'query-goal-joint.v1';
export interface FileQueryStageEvent {id:string;context:string;scope:string;label:boolean;at:number;sourceDecisionId:string;behaviorProbability:number;evidenceKind:'verified-observation'|'synthetic-feedback'}
export interface FileQueryStageSnapshot {version:'query-stage-state.v1';events:FileQueryStageEvent[]}
/** A separate predictive target for labels at the observation stage. No goal
 * outcome or unqueried object contributes; selected labels are not an OPE value. */
export class FileQueryStage {
  private events:FileQueryStageEvent[]=[];
  constructor(private readonly scopes:readonly string[]){}
  observe(e:FileQueryStageEvent){
    if(!e||!equal(Object.keys(e).sort(),['at','behaviorProbability','context','evidenceKind','id','label','scope','sourceDecisionId'])
      ||typeof e.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(e.context)||!this.scopes.includes(e.scope)||typeof e.label!=='boolean'
      ||!Number.isSafeInteger(e.at)||e.at<0||typeof e.behaviorProbability!=='number'||!Number.isFinite(e.behaviorProbability)||e.behaviorProbability<=0||e.behaviorProbability>1
      ||!['verified-observation','synthetic-feedback'].includes(e.evidenceKind)||[e.id,e.sourceDecisionId].some(x=>typeof x!=='string'||!x||x.length>256))throw Error('invalid query-stage evidence');
    const old=this.events.find(x=>x.id===e.id);if(old){if(!equal(old,e))throw Error('query-stage identity conflict');return;}
    if(this.events.length>=128||this.events.length&&e.at<this.events.at(-1)!.at)throw Error('query-stage capacity or chronology violated');
    this.events.push(structuredClone(e));
  }
  forecast(context:string){
    if(typeof context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(context))throw Error('invalid query-stage context');
    return {version:'query-stage-forecast.v1' as const,target:'query-label-given-revision-change' as const,context,
      scopes:Object.fromEntries(this.scopes.map(scope=>{const rows=this.events.filter(e=>e.context===context&&e.scope===scope),successes=rows.filter(e=>e.label).length;return [scope,{observations:rows.length,successes,probability:(1+successes)/(2+rows.length)}];})),
      prior:{successes:1,failures:1},populationIdentifiable:false as const,assumption:'predictive transfer within context and scope; observed selection may differ from future tasks'};
  }
  snapshot():FileQueryStageSnapshot{return {version:'query-stage-state.v1',events:structuredClone(this.events)};}
  restore(s:FileQueryStageSnapshot){if(!s||!equal(Object.keys(s).sort(),['events','version'])||s.version!=='query-stage-state.v1'||!Array.isArray(s.events))throw Error('invalid query-stage snapshot');const copy=new FileQueryStage(this.scopes);for(const e of s.events)copy.observe(e);if(copy.events.length!==s.events.length)throw Error('duplicate query-stage events');this.events=copy.events;}
}
