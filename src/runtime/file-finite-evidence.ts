import {isDeepStrictEqual as equal} from 'node:util';
import {beliefUpdate,type POMDP} from '../core/pomdp-planning.js';
import {fileActionDistribution} from './file-action-sampling.js';
import {finiteMarginals} from './file-finite-marginals.js';
import {FILE_INFORMATION_COST} from './file-change-contract.js';
import {fileFiniteFeedbackBank,fileFiniteFeedbackLaw,fileFiniteFeedbackTrace,readFileFiniteFeedbackDraw,type FileFiniteFeedbackDraw,type FileFiniteFeedbackTrace} from './file-finite-feedback.js';

const assumptions=['independent-pairs-given-model-and-context','all-scopes-revised','on-time-valid-manifest','query-does-not-alter-target','selection-uses-only-recorded-history-and-acquired-query'] as const;
type Bits=[boolean,boolean];
export interface FileFiniteWorldRow {query:Bits;goal:Bits;probability:number}
export interface FileFiniteWorld {
  version:'file-finite-evidence-world.v1'|'file-finite-evidence-world.v2'|'file-finite-evidence-world.v3'|'file-finite-evidence-world.v4'|'file-finite-evidence-world.v5';scopes:[string,string];assumptions:readonly string[];
  /** v3 only. At each pair boundary the latent mechanism is redrawn with the
   * stated probability. The initial law supplies omitted redraw weights.
   * Estimators change what is retained, independently of the physical law. */
  temporal?:{redrawProbability:number;estimator:'stationary'|'filtered'|'last-pair';redrawWeights?:number[]};
  /** A state combines a dynamics regime and a local mechanism. In v4 the
   * regime is permanent. In v5 it can change at pair boundaries. Both
   * transition kernels use the registered model order [from][to]. */
  transition?:{families:string[];persistentFamilies?:string[];matrix:number[][];referenceMatrix:number[][];estimator:'joint'|'reference'|'last-pair'};
  models:Array<{id:string;prior:number;contexts:Record<string,FileFiniteWorldRow[]>}>;
}
export interface FileFiniteEvidenceEvent {
  id:string;context:string;phase:'train'|'eval';at:number;sourceDecisionId:string;targetDecisionId:string;
  query:{scope:string|null;label:boolean|null;behaviorProbability:number};
  goal:{scope:string;outcome:boolean|null;behaviorProbability:number};
}
type Mode='full'|'frozen'|'reset'|'static'|'shuffled';
type Status='ready'|'contradicted'|'numerically-unresolved'|'unidentified-context';
export interface FileFiniteEvidenceSnapshot {
  version:'file-finite-evidence-state.v1';world:FileFiniteWorld;events:FileFiniteEvidenceEvent[];
  weights:number[]|null;status:Status;logPredictiveProbability:number|null;failureEventId:string|null;
  feedback?:FileFiniteFeedbackTrace[];
}
export interface FileFinitePlanInput {
  /** Explicit finite future contexts, including the current pair. Never inferred. */
  contexts:string[];queryBudget:number;creditBudget:number;additionalCostPerPair:number;maxNodes:number;
  /** Optional branch-specific forecasts. Used in value, never as paid tariff
   * or a worst-case resource guarantee. One complete branch row per context. */
  processCosts?:Array<Record<string,number>>;
}
type JointRow={model:number;row:FileFiniteWorldRow};
type Joint={rows:JointRow[];belief:number[]};
type PairLabels={context:string;queryScope:string|null;queryLabel:boolean|null;goalScope:string;outcome:boolean|null};
type VectorValue={values:number[];goals:number[];queries:number[];costs:number[];processCosts:number[];worstCost:number};
type Choice=VectorValue&{value:number};
class ModelUnavailable extends Error {constructor(readonly status:Status|'computation-limit',message:string){super(message);}}
const insist=(condition:unknown,message:string)=>{if(!condition)throw Error(`finite evidence: ${message}`);};
const keys=(value:object,expected:string[])=>equal(Object.keys(value).sort(),[...expected].sort());
const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9._/-]{1,128}$/.test(x);
const probability=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const knownSelection=(x:unknown)=>probability(x)&&Number(x)>0&&Number.isSafeInteger(Number(x)*2**48);
function groupedBelief(labels:string[],weights:number[]){
  return Object.fromEntries([...new Set(labels)].map(label=>[label,weights.reduce((p,w,i)=>p+(labels[i]===label?w:0),0)]));
}

/** Conditional finite-model inference, not an empirical identification claim.
 * Priors and complete joint laws are supplied explicitly. Missing labels are
 * marginalized. Known adaptive policy probabilities cancel in the conditional
 * model likelihood; they are validated and retained, never replaced or used as
 * inverse-propensity pseudo-counts. Model membership/stability remain assumptions. */
export class FileFiniteEvidence {
  private readonly world:FileFiniteWorld;
  private events:FileFiniteEvidenceEvent[]=[];
  private feedback:FileFiniteFeedbackTrace[]=[];
  private weights:number[]|null;
  private status:Status='ready';private logPredictiveProbability:number|null=0;private failureEventId:string|null=null;
  constructor(world:FileFiniteWorld,private readonly mode:Mode='full'){
    const temporal=world?.version==='file-finite-evidence-world.v3';
    const switching=world?.version==='file-finite-evidence-world.v5';
    const kernel=switching||world?.version==='file-finite-evidence-world.v4';
    insist(world&&keys(world,['version','scopes','assumptions','models',...(kernel?['transition']:temporal?['temporal']:[])])&&(kernel||temporal||world.version==='file-finite-evidence-world.v1'||world.version==='file-finite-evidence-world.v2'),'invalid world contract');
    insist(equal(world.assumptions,temporal||kernel?['independent-emissions-given-current-mechanism-and-context',...assumptions.slice(1)]:assumptions),'unsupported world assumptions');
    if(temporal)insist(world.temporal&&keys(world.temporal,['redrawProbability','estimator',...(world.temporal.redrawWeights===undefined?[]:['redrawWeights'])])&&probability(world.temporal.redrawProbability)
      &&['stationary','filtered','last-pair'].includes(world.temporal.estimator),'invalid temporal definition');
    insist(Array.isArray(world.scopes)&&world.scopes.length===2&&new Set(world.scopes).size===2&&world.scopes.every(s=>/^[a-z][a-z0-9_-]{0,31}$/.test(s)),'invalid scopes');
    insist(['full','frozen','reset','static','shuffled'].includes(mode),'unsupported learning control');
    insist(Array.isArray(world.models)&&world.models.length>0&&world.models.length<=8&&new Set(world.models.map(m=>m.id)).size===world.models.length,'invalid model collection');
    if(kernel){
      const t=world.transition,n=world.models.length;
      const structural=t?.persistentFamilies;
      insist(t&&keys(t,['families','matrix','referenceMatrix','estimator',...(switching&&structural!==undefined?['persistentFamilies']:[])])&&['joint','reference','last-pair'].includes(t.estimator)
        &&Array.isArray(t.families)&&t.families.length===n&&Array.from(t.families).every(id),'invalid transition families');
      if(structural!==undefined)insist(Array.isArray(structural)&&structural.length===n&&Array.from(structural).every(id),'invalid persistent families');
      const permanent=switching?structural:t!.families;
      for(const matrix of [t!.matrix,t!.referenceMatrix]){
        insist(Array.isArray(matrix)&&matrix.length===n,'invalid transition matrix');
        for(const [i,row]of matrix.entries()){
          insist(Array.isArray(row)&&row.length===n&&Array.from(row).every((p,j)=>probability(p)&&Number.isSafeInteger(p*2**48)
            &&(!permanent||p===0||permanent[i]===permanent[j]))&&row.reduce((a,p)=>a+p*2**48,0)===2**48,'invalid transition row or family change');
        }
      }
    }
    const renewal=world.temporal?.redrawWeights;
    if(renewal!==undefined)insist(Array.isArray(renewal)&&renewal.length===world.models.length&&Array.from(renewal).every(probability)
      &&Math.abs(renewal.reduce((n,p)=>n+p,0)-1)<1e-12,'invalid redraw law');
    for(const model of world.models){
      insist(model&&keys(model,['id','prior','contexts'])&&id(model.id)&&probability(model.prior),'missing or invalid explicit model prior');
      insist(model.contexts&&typeof model.contexts==='object'&&!Array.isArray(model.contexts)&&Object.keys(model.contexts).length>0&&Object.keys(model.contexts).length<=8,'invalid contexts');
      for(const [context,rows]of Object.entries(model.contexts)){
        insist(id(context)&&Array.isArray(rows)&&rows.length>0&&rows.length<=16,'invalid finite outcome support');
        const outcomes=new Set<string>();let mass=0;
        for(const row of rows){
          insist(row&&keys(row,['query','goal','probability'])&&[row.query,row.goal].every(v=>Array.isArray(v)&&v.length===2&&v.every(b=>typeof b==='boolean'))
            &&probability(row.probability)&&row.probability>0,'invalid joint outcome');
          const code=[...row.query,...row.goal].map(Number).join('');insist(!outcomes.has(code),'duplicate joint outcome');outcomes.add(code);mass+=row.probability;
        }
        insist(Math.abs(mass-1)<1e-12,'joint law must already sum to one');
      }
    }
    insist(Math.abs(world.models.reduce((n,m)=>n+m.prior,0)-1)<1e-12,'explicit priors must sum to one');
    this.world=structuredClone(world);this.weights=world.models.map(m=>m.prior);
  }
  private initial(){return this.world.models.map(m=>m.prior);}
  private effective(weights:number[],phase:'train'|'eval'){return phase==='eval'&&this.mode==='reset'?this.initial():[...weights];}
  private joint(context:string,weights:number[]):Joint{
    if(!id(context))throw Error('finite evidence: invalid context');
    const rows:JointRow[]=[],belief:number[]=[];
    for(const [i,model]of this.world.models.entries()){
      if(weights[i]===0)continue;
      const law=Object.hasOwn(model.contexts,context)?model.contexts[context]:undefined;
      if(!law)throw new ModelUnavailable('unidentified-context',`model ${model.id} has no law for ${context}`);
      for(const row of law){rows.push({model:i,row});belief.push(weights[i]*row.probability);}
    }
    return {rows,belief};
  }
  private condition(joint:Joint,select:(r:JointRow)=>boolean):Joint{
    const mask=joint.rows.map(select),mass=joint.belief.reduce((n,p,i)=>n+(mask[i]?p:0),0);
    if(mass===0)throw new ModelUnavailable('contradicted','observation has zero probability in every remaining model');
    if(mass<1e-12)throw new ModelUnavailable('numerically-unresolved','observation is below the existing belief kernel normalization threshold');
    // Reuse the repository's validated state/action/observation kernel. The
    // latent pair does not transition between observing Q and selected Y.
    const n=joint.rows.length,pomdp:POMDP={name:'file-finite-pair-conditioning',states:joint.rows.map((_,i)=>String(i)),actions:['condition'],observations:['seen','other'],gamma:1,
      transitions:joint.rows.map((_,i)=>[Array.from({length:n},(_,j)=>Number(i===j))]),O:[mask.map(x=>[Number(x),Number(!x)])],rewards:joint.rows.map(()=>[0])};
    return {rows:joint.rows,belief:beliefUpdate(pomdp,joint.belief,0,0).belief};
  }
  private marginal(joint:Joint){const weights=this.initial().map(()=>0);for(let i=0;i<joint.rows.length;i++)weights[joint.rows[i].model]+=joint.belief[i];return weights;}
  private selected(joint:Joint,part:'query'|'goal',context:string,weights:number[],query?:{scope:string;label:boolean}){
    if(this.world.version!=='file-finite-evidence-world.v1')return finiteMarginals(this.world,weights,context,part,query);
    return Object.fromEntries(this.world.scopes.map((s,i)=>[s,joint.belief.reduce((n,p,j)=>n+p*Number(joint.rows[j].row[part][i]),0)]));
  }
  private mask(event:FileFiniteEvidenceEvent,outcome=event.goal.outcome){
    const qi=event.query.scope===null?-1:this.world.scopes.indexOf(event.query.scope),gi=this.world.scopes.indexOf(event.goal.scope);
    return (r:JointRow)=>(event.query.label===null||r.row.query[qi]===event.query.label)&&(outcome===null||r.row.goal[gi]===outcome);
  }
  private fixed(phase:'train'|'eval'){return phase==='eval'&&['frozen','static'].includes(this.mode);}
  private retrieval(){return (this.world.temporal??this.world.transition)?.estimator==='last-pair';}
  private recent(context:string,phase:'train'|'eval'){
    for(let i=this.events.length-1;i>=0;i--){
      const e=this.events[i];
      if(e.context!==context||e.query.label===null||e.goal.outcome===null||this.fixed(phase)&&e.phase!=='train')continue;
      const outcome=this.mode==='shuffled'&&e.phase==='eval'?this.feedback.find(f=>f.targetDecisionId===e.targetDecisionId)?.label:e.goal.outcome;
      if(typeof outcome==='boolean')return {id:e.id,context,queryScope:e.query.scope,queryLabel:e.query.label,goalScope:e.goal.scope,outcome};
    }
    return null;
  }
  private atContext(context:string,phase:'train'|'eval',incoming:number[],candidate?:PairLabels){
    if(phase==='eval'&&this.mode==='reset')return this.initial();
    if(!this.retrieval())return incoming;
    const pair=!this.fixed(phase)&&candidate?.context===context&&candidate.queryLabel!==null&&candidate.outcome!==null
      ?candidate:this.recent(context,phase);
    if(!pair)return this.initial();
    const qi=this.world.scopes.indexOf(pair.queryScope!),gi=this.world.scopes.indexOf(pair.goalScope);
    const joint=this.joint(context,this.initial());
    return this.marginal(this.condition(joint,r=>r.row.query[qi]===pair.queryLabel&&r.row.goal[gi]===pair.outcome));
  }
  private learned(weights:number[],posterior:number[],phase:'train'|'eval',context:string,pair:PairLabels){
    if(this.retrieval())return this.atContext(context,phase,weights,pair);
    if(this.fixed(phase))return [...weights];
    if(this.world.transition){
      const t=this.world.transition,matrix=t.estimator==='reference'?t.referenceMatrix:t.matrix;
      return posterior.map((_,j)=>posterior.reduce((p,w,i)=>p+w*matrix[i][j],0));
    }
    if(this.world.temporal?.estimator!=='filtered')return posterior;
    const h=this.world.temporal.redrawProbability;
    const renewal=this.world.temporal.redrawWeights??this.initial();
    return posterior.map((p,i)=>(1-h)*p+h*renewal[i]);
  }
  private validateEvent(event:FileFiniteEvidenceEvent){
    insist(event&&keys(event,['id','context','phase','at','sourceDecisionId','targetDecisionId','query','goal'])&&[event.id,event.context,event.sourceDecisionId,event.targetDecisionId].every(id)
      &&event.id===event.targetDecisionId+'/finite-pair'&&event.sourceDecisionId!==event.targetDecisionId
      &&['train','eval'].includes(event.phase)&&Number.isSafeInteger(event.at)&&event.at>=0,'invalid event identity or time');
    const {query:q,goal:g}=event;
    insist(q&&keys(q,['scope','label','behaviorProbability'])&&(q.scope===null||this.world.scopes.includes(q.scope))
      &&(q.label===null||typeof q.label==='boolean')&&(q.scope!==null||q.label===null)&&knownSelection(q.behaviorProbability),'unknown query selection probability or label');
    insist(g&&keys(g,['scope','outcome','behaviorProbability'])&&this.world.scopes.includes(g.scope)&&(g.outcome===null||typeof g.outcome==='boolean')&&knownSelection(g.behaviorProbability),'unknown action selection probability or outcome');
  }
  observe(input:FileFiniteEvidenceEvent,originalFeedback?:FileFiniteFeedbackDraw){
    this.validateEvent(input);const event=structuredClone(input),old=this.events.find(e=>e.id===event.id);
    const shuffled=this.mode==='shuffled'&&event.phase==='eval',draw=shuffled?readFileFiniteFeedbackDraw(originalFeedback):undefined;
    insist(shuffled||originalFeedback===undefined,'unexpected synthetic feedback draw');
    if(old){insist(equal(old,event)&&equal(this.feedback.find(f=>f.targetDecisionId===event.targetDecisionId)?.draw,draw),'event identity conflict');return;}
    insist(!this.events.some(e=>e.sourceDecisionId===event.sourceDecisionId||e.targetDecisionId===event.targetDecisionId),'original pair receipt already consumed');
    insist(this.events.length<128&&(!this.events.length||event.at>=this.events.at(-1)!.at),'archive capacity or chronology exceeded');
    let weights=this.weights,status=this.status,logPredictiveProbability=this.logPredictiveProbability,failureEventId=this.failureEventId;
    const feedback=shuffled?fileFiniteFeedbackTrace(this.events,event,draw):undefined;
    if(weights&&status==='ready'){
      try{
        const start=this.atContext(event.context,event.phase,weights);
        const joint=this.joint(event.context,start),mask=this.mask(event),mass=joint.belief.reduce((n,p,i)=>n+(mask(joint.rows[i])?p:0),0);
        // Score the factual result under its original predictive law. A
        // resampled target is separate synthetic attribution, never a fact.
        const factual=this.condition(joint,mask),posterior=this.marginal(feedback?this.condition(joint,this.mask(event,feedback.label)):factual);
        weights=this.learned(start,posterior,event.phase,event.context,{context:event.context,queryScope:event.query.scope,
          queryLabel:event.query.label,goalScope:event.goal.scope,outcome:event.goal.outcome===null?null:feedback?feedback.label:event.goal.outcome});
        logPredictiveProbability=logPredictiveProbability!+Math.log(mass);
      }catch(e){if(!(e instanceof ModelUnavailable))throw e;status=e.status as Status;weights=null;logPredictiveProbability=null;failureEventId=event.id;}
    }
    this.events.push(event);if(feedback)this.feedback.push(feedback);this.weights=weights;this.status=status;this.logPredictiveProbability=logPredictiveProbability;this.failureEventId=failureEventId;
  }
  forecast(context:string,query?:{scope:string;label:boolean},phase:'train'|'eval'='eval'){
    if(!this.weights)return {status:this.status,query:null,goal:null,weights:null,policyValueIdentifiable:false as const};
    try{
      const weights=this.atContext(context,phase,this.weights);
      let joint=this.joint(context,weights);
      if(query){insist(this.world.scopes.includes(query.scope)&&typeof query.label==='boolean','invalid acquired query');const i=this.world.scopes.indexOf(query.scope);joint=this.condition(joint,r=>r.row.query[i]===query.label);}
      return {status:'model-conditional' as const,query:this.selected(joint,'query',context,weights,query),goal:this.selected(joint,'goal',context,weights,query),weights:this.marginal(joint),policyValueIdentifiable:false as const};
    }catch(e){if(!(e instanceof ModelUnavailable))throw e;return {status:e.status,query:null,goal:null,weights:null,policyValueIdentifiable:false as const};}
  }
  snapshot():FileFiniteEvidenceSnapshot{return {version:'file-finite-evidence-state.v1',world:structuredClone(this.world),events:structuredClone(this.events),weights:this.weights?[...this.weights]:null,status:this.status,logPredictiveProbability:this.logPredictiveProbability,failureEventId:this.failureEventId,...(this.mode==='shuffled'?{feedback:structuredClone(this.feedback)}:{})};}
  restore(input:FileFiniteEvidenceSnapshot){
    insist(input&&input.version==='file-finite-evidence-state.v1'&&equal(input.world,this.world)&&Array.isArray(input.events),'incompatible snapshot');
    const copy=new FileFiniteEvidence(this.world,this.mode);for(const e of input.events)copy.observe(e,input.feedback?.find(f=>f.targetDecisionId===e.targetDecisionId)?.draw);
    insist(equal(copy.snapshot(),input),'checkpoint contradicts replayed evidence');
    this.events=copy.events;this.feedback=copy.feedback;this.weights=copy.weights;this.status=copy.status;this.logPredictiveProbability=copy.logPredictiveProbability;this.failureEventId=copy.failureEventId;
  }
  /** Bounded exact enumeration within the supplied model collection. Model-wise
   * values evaluate the SAME observation-dependent policy, not a separate
   * clairvoyant policy per model. Ranges are sensitivity ranges, never CIs/OPE.
   * Business choices use the existing myopic epsilon law; this optimizes query
   * choices in that reference policy, not arbitrary business experiments.
   * Every pair pays observation closure + business execution/verification and
   * outcome-dependent failure cost. Host CPU/wait must still be independently
   * metered; additionalCostPerPair is an explicit forecast, not measured cost. */
  plan(input:FileFinitePlanInput,phase:'train'|'eval'='eval'){
    insist(['train','eval'].includes(phase),'invalid planning phase');
    insist(input&&keys(input,['contexts','queryBudget','creditBudget','additionalCostPerPair','maxNodes',...(input.processCosts!==undefined?['processCosts']:[])])&&Array.isArray(input.contexts)
      &&input.contexts.length>=1&&input.contexts.length<=2&&input.contexts.every(id)&&Number.isSafeInteger(input.queryBudget)&&input.queryBudget>=0&&input.queryBudget<=2
      &&Number.isFinite(input.creditBudget)&&input.creditBudget>=0&&Number.isFinite(input.additionalCostPerPair)&&input.additionalCostPerPair>=0
      &&Number.isSafeInteger(input.maxNodes)&&input.maxNodes>=1&&input.maxNodes<=50000,'invalid finite horizon or budget');
    if(input.processCosts!==undefined)insist(Array.isArray(input.processCosts)&&input.processCosts.length===input.contexts.length
      &&input.processCosts.every(row=>row&&keys(row,['none',...this.world.scopes.map(s=>'inspect:'+s)])&&Object.values(row).every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1e9)),'invalid process branch cost forecast');
    let nodes=0;const horizon=input.contexts.length,scopes=this.world.scopes,mode=phase==='train'?'full':this.mode;
    const metadata={version:'file-finite-evidence-plan.v1' as const,horizon,contexts:[...input.contexts],unit:'work-credit',policyValueIdentifiable:false as const,
      confidenceInterval:null,returnBoundClaimed:false as const,assumptions:[...this.world.assumptions],additionalCostPerPair:input.additionalCostPerPair,
      costScope:'fixed domain tariff plus declared additional cost; actual process costs require separate metering',
      ...(input.processCosts?{processCostScope:'branch forecast subtracted from value; excluded from tariff reservation and worstCaseCost',actualProcessCostsIncluded:false as const}:{}),
      ...(this.world.temporal?{temporal:{...this.world.temporal},...(this.world.temporal.estimator==='last-pair'?
        {retrievedEventId:mode==='reset'?null:this.recent(input.contexts[0],phase)?.id??null}:{})}:{}),
      ...(this.world.transition&&this.retrieval()?{retrievedEventId:mode==='reset'?null:this.recent(input.contexts[0],phase)?.id??null}:{}),
      ...(phase==='train'?{phase}:{}),...(mode==='shuffled'?{feedbackControl:'past-observed-goal-resample.v1',parameterInterpretation:'synthetic-control-weights-not-factual-posterior'}:{})};
    const unavailable=(status:string,reason:string)=>({...metadata,status,reason,selected:null,choices:null,nodes});
    if(!this.weights)return unavailable(this.status,'model evidence unresolved');
    // Synthetic feedback may eliminate a mechanism from the learner's belief
    // while that mechanism can still generate this branch's REAL outcome.
    // Values therefore integrate every root-supported mechanism; policy choices
    // still use the learned belief. The horizon is bounded to two pairs.
    const tick=()=>{if(++nodes>input.maxNodes)throw new ModelUnavailable('computation-limit','finite planning work limit reached');};
    const zero=():VectorValue=>({values:this.initial().map(()=>0),goals:this.initial().map(()=>0),queries:this.initial().map(()=>0),costs:this.initial().map(()=>0),processCosts:this.initial().map(()=>0),worstCost:0});
    const renewal=this.world.temporal?.redrawWeights??this.initial();
    const scalar=(w:number[],v:number[])=>w.reduce((n,p,i)=>n+p*v[i],0);
    const solve=(incoming:number[],index:number,budget:number,credits:number,physicalSupport:boolean[]):{selected:string;choices:Record<string,Choice>;best:Choice}|null=>{
      tick();const weights=this.effective(incoming,phase),joint=this.joint(input.contexts[index],weights),choices:Record<string,Choice>={};
      const physicalRows=mode==='shuffled'||this.world.temporal||this.world.transition?this.joint(input.contexts[index],weights.map((w,i)=>Number(w>0||physicalSupport[i]))).rows:joint.rows;
      for(const key of ['none',...(budget>0&&mode!=='static'?scopes.map(s=>'inspect:'+s):[])]){
        const query=key==='none'?null:key.slice(8),qi=query===null?-1:scopes.indexOf(query),queryCost=query===null?0:FILE_INFORMATION_COST;
        const worstCurrent=2.9+input.additionalCostPerPair+queryCost;if(credits+1e-12<worstCurrent)continue;
        const value=zero();let feasible=true;
        for(const label of query===null?[null]:[false,true]){
          const qMask=(r:JointRow)=>label===null||r.row.query[qi]===label;
          const qMass=joint.belief.reduce((n,p,j)=>n+(qMask(joint.rows[j])?p:0),0);if(!physicalRows.some(qMask))continue;
          tick();const observation=query!==null&&label!==null?{scope:query,label}:undefined;
          const prediction=qMass?this.selected(this.condition(joint,qMask),'goal',input.contexts[index],weights,observation):Object.fromEntries(scopes.map(s=>[s,.5]));
          const preferred=mode==='static'||qMass===0?scopes[0]:scopes.reduce((a,b)=>prediction[b]>prediction[a]?b:a),law=fileActionDistribution(scopes,preferred).probabilities;
          for(const [gi,scope]of scopes.entries())for(const outcome of [false,true]){
            const mask=(r:JointRow)=>qMask(r)&&r.row.goal[gi]===outcome,probabilityByModel=this.initial().map(()=>0);
            for(const r of physicalRows)if(mask(r))probabilityByModel[r.model]+=r.row.probability*law[scope];
            const branchMass=scalar(weights,probabilityByModel);if(index+1<horizon?branchMass===0:probabilityByModel.every(p=>p===0))continue;tick();
            const spent=worstCurrent-(outcome?.5:0),processCost=input.processCosts?.[index][key]??0,currentValue=10*Number(outcome)-spent-processCost;
            const feedback=mode==='shuffled'&&index+1<horizon?fileFiniteFeedbackLaw(fileFiniteFeedbackBank(this.events,input.contexts[index])):[{label:outcome,probability:1}];
            for(const synthetic of feedback){
              const next=index+1===horizon?{best:zero()}:(()=>{const learnedMask=(r:JointRow)=>qMask(r)&&(synthetic.label===null||r.row.goal[gi]===synthetic.label);
                const after=this.marginal(this.condition(joint,learnedMask)),h=this.world.temporal?.redrawProbability??0;
                const matrix=this.world.transition?.matrix;
                const support=matrix?weights.map((_,j)=>matrix.some((row,i)=>physicalSupport[i]&&probabilityByModel[i]>0&&row[j]>0)):
                  this.world.temporal?renewal.map((p,i)=>h>0&&p>0||h<1&&physicalSupport[i]&&probabilityByModel[i]>0):physicalSupport;
                const nextWeights=this.learned(weights,after,phase,input.contexts[index+1],{context:input.contexts[index],queryScope:query,queryLabel:label,goalScope:scope,outcome:synthetic.label});
                return solve(nextWeights,index+1,budget-Number(query!==null),credits-spent,support);})();
              if(!next){feasible=false;break;}
              value.worstCost=Math.max(value.worstCost,spent+next.best.worstCost);
              // Project the continuation utility of each possible next mechanism
              // back to the actual current mechanism. Belief updates alone do
              // not account for a physical transition.
              const hazard=this.world.temporal?.redrawProbability;
              let nextValue=next.best;
              const matrix=this.world.transition?.matrix;
              if((hazard||matrix)&&index+1<horizon){
                nextValue={...next.best};
                for(const k of ['values','goals','queries','costs','processCosts'] as const){
                  if(matrix)nextValue[k]=matrix.map(row=>scalar(row,next.best[k]));
                  else{
                    const mean=scalar(renewal,next.best[k]);
                    nextValue[k]=next.best[k].map(v=>(1-hazard!)*v+hazard!*mean);
                  }
                }
              }
              for(let i=0;i<weights.length;i++){
                const mass=probabilityByModel[i]*synthetic.probability;value.values[i]+=mass*(currentValue+nextValue.values[i]);
                value.goals[i]+=mass*(Number(outcome)+nextValue.goals[i]);value.queries[i]+=mass*(Number(query!==null)+nextValue.queries[i]);value.costs[i]+=mass*(spent+nextValue.costs[i]);
                value.processCosts[i]+=mass*(processCost+nextValue.processCosts[i]);
              }
            }
          }
          if(!feasible)break;
        }
        if(feasible)choices[key]={...value,value:scalar(weights,value.values)};
      }
      const available=Object.keys(choices);if(!available.length)return null;
      const selected=available.reduce((a,b)=>choices[b].value>choices[a].value+1e-12?b:a);return {selected,choices,best:choices[selected]};
    };
    try{
      const weights=this.atContext(input.contexts[0],phase,this.weights);for(const context of input.contexts)this.joint(context,weights);
      const result=solve(weights,0,input.queryBudget,input.creditBudget,weights.map(w=>w>0));if(!result||!result.choices.none)return unavailable('budget-infeasible','no common feasible no-query baseline');
      const baseline=result.choices.none,choices=Object.fromEntries(Object.entries(result.choices).map(([key,c])=>{
        const differences=c.values.map((v,i)=>v-baseline.values[i]),supported=differences.filter((_,i)=>weights[i]>0);
        return [key,{value:c.value,increment:c.value-baseline.value,expectedGoals:scalar(weights,c.goals),expectedQueries:scalar(weights,c.queries),expectedCost:scalar(weights,c.costs),worstCaseCost:c.worstCost,
          ...(input.processCosts?{expectedProcessCost:scalar(weights,c.processCosts),expectedCostWithProcessForecast:scalar(weights,c.costs)+scalar(weights,c.processCosts)}:{}),
          modelValues:this.world.models.filter((_,i)=>weights[i]>0).map(m=>{const i=this.world.models.indexOf(m);return {id:m.id,value:c.values[i],increment:differences[i]};}),
          conditionalModelRange:[Math.min(...supported),Math.max(...supported)]}];
      }));
      const t=this.world.transition,switching=this.world.version==='file-finite-evidence-world.v5';
      const permanent=switching?t?.persistentFamilies:t?.families;
      return {...metadata,status:'model-conditional' as const,selected:result.selected,choices,nodes,weights:[...weights],
        ...(permanent?{familyBelief:groupedBelief(permanent,weights)}:{}),
        ...(switching&&t?{regimeBelief:groupedBelief(t.families,weights)}:{}),
        rangeInterpretation:'paired value differences for the same learned policy within the supplied model collection; not a confidence or population bound'};
    }catch(e){if(!(e instanceof ModelUnavailable))throw e;return unavailable(e.status,e.message);}
  }
}
