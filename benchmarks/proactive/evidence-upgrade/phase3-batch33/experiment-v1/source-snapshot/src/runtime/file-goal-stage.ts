import {isDeepStrictEqual as equal} from 'node:util';

export interface FileGoalStageEvent {
  id:string; context:string; scope:string; selectedScope:string; outcome:boolean;
  at:number; decisionId:string; behaviorProbability:number;
  evidenceKind:'verified-goal'|'synthetic-feedback';
}
export interface FileGoalStageSnapshot {version:'goal-stage-state.v1';events:FileGoalStageEvent[]}

/** Predictive, prior-smoothed self-normalized inverse-propensity estimate.
 * These weighted observations are not Bayesian posterior counts or an OPE
 * certificate. Stability, positivity and complete eligible outcomes are needed
 * for transfer; adaptive sampling and the smoothing introduce uncertainty. */
export class FileGoalStage {
  private events:FileGoalStageEvent[]=[];
  constructor(private readonly scopes:readonly string[]){}
  observe(e:FileGoalStageEvent){
    if(!e||!equal(Object.keys(e).sort(),['at','behaviorProbability','context','decisionId','evidenceKind','id','outcome','scope','selectedScope'])
      ||typeof e.context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(e.context)||!this.scopes.includes(e.scope)||!this.scopes.includes(e.selectedScope)
      ||typeof e.outcome!=='boolean'||!Number.isSafeInteger(e.at)||e.at<0
      ||!Number.isFinite(e.behaviorProbability)||e.behaviorProbability<=0||e.behaviorProbability>1||!Number.isSafeInteger(e.behaviorProbability*2**48)
      ||!['verified-goal','synthetic-feedback'].includes(e.evidenceKind)||e.evidenceKind==='verified-goal'&&e.scope!==e.selectedScope
      ||[e.id,e.decisionId].some(x=>typeof x!=='string'||!x||x.length>256))throw Error('invalid goal-stage evidence');
    const old=this.events.find(x=>x.id===e.id);if(old){if(!equal(old,e))throw Error('goal-stage identity conflict');return;}
    if(this.events.length>=128||this.events.length&&e.at<this.events.at(-1)!.at)throw Error('goal-stage capacity or chronology violated');
    this.events.push(structuredClone(e));
  }
  forecast(context:string){
    if(typeof context!=='string'||!/^[a-zA-Z0-9._/-]{1,96}$/.test(context))throw Error('invalid goal-stage context');
    return {version:'goal-stage-forecast.v1' as const,target:'goal-acceptance-given-revision-change-and-valid-execution' as const,context,
      estimator:'prior-smoothed-self-normalized-propensity' as const,
      scopes:Object.fromEntries(this.scopes.map(scope=>{const rows=this.events.filter(e=>e.context===context&&e.scope===scope);let weight=0,successWeight=0,squaredWeight=0;for(const r of rows){const w=1/r.behaviorProbability;weight+=w;successWeight+=w*Number(r.outcome);squaredWeight+=w*w;}return [scope,{observations:rows.length,weight,successWeight,squaredWeight,effectiveSampleSize:squaredWeight?weight*weight/squaredWeight:0,probability:(1+successWeight)/(2+weight)}];})),
      prior:{successWeight:1,failureWeight:1},populationIdentifiable:false as const,
      assumptions:['original conditional action probabilities and positive support','complete eligible verified outcomes; missing outcomes are not zero labels','predictive stability within context and scope; no population or causal interval claimed']};
  }
  snapshot():FileGoalStageSnapshot{return {version:'goal-stage-state.v1',events:structuredClone(this.events)};}
  restore(s:FileGoalStageSnapshot){if(!s||!equal(Object.keys(s).sort(),['events','version'])||s.version!=='goal-stage-state.v1'||!Array.isArray(s.events))throw Error('invalid goal-stage snapshot');const copy=new FileGoalStage(this.scopes);for(const e of s.events)copy.observe(e);if(copy.events.length!==s.events.length)throw Error('duplicate goal-stage events');this.events=copy.events;}
}

/** Project a learned conditional probability contrast into the feasible joint
 * distribution with the separately learned Q and Y marginals. This is a model
 * composition rule, not causal identification or a conditional calibration claim. */
export function coherentGoalBranches(query:number,goal:number,rawFalse:number,rawTrue:number){
  if(![query,goal,rawFalse,rawTrue].every(x=>Number.isFinite(x)&&x>=0&&x<=1)||query<=0||query>=1)throw Error('invalid joint-stage probabilities');
  const requested=rawTrue-rawFalse,lower=Math.max((goal-1)/query,-goal/(1-query)),upper=Math.min(goal/query,(1-goal)/(1-query)),contrast=Math.max(lower,Math.min(upper,requested));
  return {false:Math.max(0,Math.min(1,goal-query*contrast)),true:Math.max(0,Math.min(1,goal+(1-query)*contrast)),requestedContrast:requested,contrast,lower,upper};
}
