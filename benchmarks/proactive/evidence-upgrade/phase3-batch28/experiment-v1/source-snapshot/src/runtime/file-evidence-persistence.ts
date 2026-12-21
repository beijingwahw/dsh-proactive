import {isDeepStrictEqual as equal} from 'node:util';
import {coherentGoalBranches,type FileGoalStage} from './file-goal-stage.js';
import {fileActionDistribution} from './file-action-sampling.js';
export interface FileEvidencePersistenceConfig {version:'acquired-transition.v1';maxLagMs:number;minimumPairs:number}
export interface FileEvidencePair {id:string;context:string;scope:string;queryLabel:boolean;outcome:boolean;at:number;sourceDecisionId:string;targetDecisionId:string;behaviorProbability:number;evidenceKind:'verified-pair'|'synthetic-feedback'}
export interface FileEvidencePersistenceSnapshot {version:'acquired-transition-state.v1';config:FileEvidencePersistenceConfig;events:FileEvidencePair[]}
/** Conditional predictive model of observed same-role pairs. Selected labels
 * are not a population sample: transfer assumes conditional stability given
 * context, scope and query label. No causal or return bound is claimed. */
export class FileEvidencePersistence {
 readonly config:Readonly<FileEvidencePersistenceConfig>;
 private events:FileEvidencePair[]=[];
 constructor(private readonly scopes:readonly string[],c:FileEvidencePersistenceConfig){
  if(!c||!equal(Object.keys(c).sort(),['maxLagMs','minimumPairs','version'])||c.version!=='acquired-transition.v1'||!Number.isSafeInteger(c.maxLagMs)||c.maxLagMs<1||c.maxLagMs>3600000||!Number.isSafeInteger(c.minimumPairs)||c.minimumPairs<1||c.minimumPairs>64)throw Error('invalid evidence persistence contract');
  this.config=Object.freeze({...c});
 }
 observe(e:FileEvidencePair){
  if(!e||!equal(Object.keys(e).sort(),['at','behaviorProbability','context','evidenceKind','id','outcome','queryLabel','scope','sourceDecisionId','targetDecisionId'])||!this.scopes.includes(e.scope)||typeof e.context!=='string'||!(/^[a-zA-Z0-9._/-]{1,96}$/.test(e.context))||typeof e.queryLabel!=='boolean'||typeof e.outcome!=='boolean'||!Number.isSafeInteger(e.at)||e.at<0||typeof e.behaviorProbability!=='number'||!Number.isFinite(e.behaviorProbability)||e.behaviorProbability<=0||e.behaviorProbability>1||!['verified-pair','synthetic-feedback'].includes(e.evidenceKind)||[e.id,e.sourceDecisionId,e.targetDecisionId].some(x=>typeof x!=='string'||!x||x.length>256))throw Error('invalid acquired evidence pair');
  const old=this.events.find(x=>x.id===e.id);if(old){if(!equal(old,e))throw Error('evidence pair identity conflict');return;}
  if(this.events.length>=128||this.events.length&&e.at<this.events.at(-1)!.at)throw Error('evidence pair capacity or chronology violated');
  this.events.push(structuredClone(e));
 }
 forecast(context:string){
  if(typeof context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(context))throw Error('invalid evidence context');
  return Object.fromEntries(this.scopes.map(scope=>[scope,Object.fromEntries([false,true].map(label=>{const xs=this.events.filter(e=>e.context===context&&e.scope===scope&&e.queryLabel===label),successes=xs.filter(e=>e.outcome).length;return [String(label),{observations:xs.length,successes,probability:(1+successes)/(2+xs.length),identified:xs.length>=this.config.minimumPairs}];}))])) as Record<string,Record<'false'|'true',{observations:number;successes:number;probability:number;identified:boolean}>>;
 }
 snapshot():FileEvidencePersistenceSnapshot{return {version:'acquired-transition-state.v1',config:{...this.config},events:structuredClone(this.events)};}
 restore(s:FileEvidencePersistenceSnapshot){if(!s||!equal(Object.keys(s).sort(),['config','events','version'])||s.version!=='acquired-transition-state.v1'||!equal(s.config,this.config)||!Array.isArray(s.events))throw Error('incompatible evidence persistence snapshot');const copy=new FileEvidencePersistence(this.scopes,this.config);for(const e of s.events)copy.observe(e);if(copy.events.length!==s.events.length)throw Error('duplicate persistence events');this.events=copy.events;}
}
export function fileEvidenceValue(input:{scopes:readonly string[];model:ReturnType<FileEvidencePersistence['forecast']>;currentChange:Record<string,number>;currentAcceptance:Record<string,number>;futureChange:Record<string,number>;cost:number;fixedPreferred?:string;queryAffectsChoice?:false;queryPreferred?:true;fixedResponse?:true;goalForecast?:ReturnType<FileGoalStage['forecast']>}){
 const {scopes,model}=input;if(input.fixedResponse)input={...input,currentAcceptance:Object.fromEntries(scopes.map(s=>[s,.5]))};
 for(const v of [input.currentChange,input.currentAcceptance,input.futureChange])if(!equal(Object.keys(v),scopes)||Object.values(v).some(x=>!Number.isFinite(x)||x<0||x>1))throw Error('invalid original evidence-value forecast');
 if(!Number.isFinite(input.cost)||input.cost<0)throw Error('invalid evidence price');
 if(input.fixedPreferred!==undefined&&!scopes.includes(input.fixedPreferred)||input.queryAffectsChoice!==undefined&&input.queryAffectsChoice!==false)throw Error('invalid downstream evidence policy');
 const joint=input.goalForecast?{version:'query-goal-joint.v1' as const,goalForecast:structuredClone(input.goalForecast),conditional:Object.fromEntries(scopes.map(s=>[s,coherentGoalBranches(input.currentAcceptance[s],input.goalForecast!.scopes[s].probability,model[s].false.probability,model[s].true.probability)])),interpretation:'marginal-compatible projected contrast; not causal or conditional calibration'}:undefined;
 if(joint&&input.fixedResponse)throw Error('fixed response cannot replace joint-stage model');
 const probability=(s:string,label:boolean)=>input.fixedResponse?(label?.75:.25):joint?.conditional[s][String(label) as 'false'|'true']??model[s][String(label) as 'false'|'true'].probability;
 const eligible=scopes.filter(s=>input.fixedResponse||model[s].false.identified&&model[s].true.identified);
 const marginal=Object.fromEntries(scopes.map(s=>[s,joint?.goalForecast.scopes[s].probability??(1-input.currentAcceptance[s])*probability(s,false)+input.currentAcceptance[s]*probability(s,true)]));
 const expected=(conditional:Record<string,number>,queried?:string)=>{const predictions=Object.fromEntries(scopes.map(s=>[s,input.futureChange[s]*conditional[s]])),best=queried??input.fixedPreferred??scopes.reduce((a,b)=>predictions[b]>predictions[a]?b:a),law=fileActionDistribution(scopes,best).probabilities;return scopes.reduce((n,s)=>n+predictions[s]*law[s],0);};
 const baseline=expected(marginal),values=Object.fromEntries(scopes.map(s=>{
  if(!eligible.includes(s))return [s,null];let predicted=(1-input.currentChange[s])*baseline;
  for(const label of [false,true])predicted+=input.currentChange[s]*(label?input.currentAcceptance[s]:1-input.currentAcceptance[s])*(input.queryAffectsChoice===false?baseline:expected({...marginal,[s]:probability(s,label)},input.queryPreferred?s:undefined));
  return [s,{goalProbability:predicted,netIncrement:10.5*(predicted-baseline)-input.cost}];
 })) as Record<string,{goalProbability:number;netIncrement:number}|null>;
 const best=eligible.reduce<string|undefined>((a,b)=>a===undefined||values[b]!.netIncrement>values[a]!.netIncrement+1e-12?b:a,undefined);
 return {version:'file-delayed-evidence-value.v1' as const,identified:best!==undefined,reason:best===undefined?'insufficient-same-scope-pairs':'conditional-model-projection',bestScope:best??null,netIncrement:best===undefined?null:values[best]!.netIncrement,model:structuredClone(model),...(joint?{joint}:{}),currentChange:{...input.currentChange},currentAcceptance:{...input.currentAcceptance},futureChange:{...input.futureChange},...(input.fixedResponse?{fixedResponse:true as const,modelSource:'fixed-response-rule-not-learned'}:{}),...(input.queryPreferred?{queryPreferred:true as const}:{}),...(input.fixedPreferred!==undefined?{fixedPreferred:input.fixedPreferred}:{}),...(input.queryAffectsChoice===false?{queryAffectsChoice:false as const}:{}),marginal,baselineGoalProbability:baseline,values,cost:input.cost,unit:'work-credit',modelReadinessOnly:true,policyValueIdentifiable:false,returnBoundClaimed:false,assumptions:['conditional stability by context, scope and query label','future change uses the original same-window forecast','unobserved scopes remain marginal; no inferred hidden label','fixed on-time execution and one subsequent task','process cost outside fixed tariff is not predicted here']};
}
