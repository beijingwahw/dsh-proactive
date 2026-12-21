import type {AuditRule} from './file-audit-timing.js';
import {isViabilityRule} from './file-reference-viability.js';
import {isSuffixRule,type SuffixRule} from './file-reference-suffix.js';
import {readInfluence} from './file-read-review.js';
import type {FileChangeRecord} from './file-change-contract.js';
import type {ScopeWindowEvidence} from '../scope-window.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';
import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST, VALID_CONFIG_CHANGE_CONTRACT as cost} from './file-change-contract.js';
import {FILE_TASK_DISCOUNTS} from './file-task-discounts.js';
import {FileTaskMemory, switchingBelief, trackingBelief, type TrackingArm, type FileTaskMemorySnapshot, type FileSwitchingMass} from './file-task-memory.js';

// Distinguish an unobserved changed label from both an unchanged window and
// a verified miss. Only a changed file can supply a conditional label.
const enum Outcome { Unchanged, Hidden, Invalid, Valid }

interface Branch {
  change:number;
  valid:number;
  goal:number;
  net:number;
  next:(outcome:Outcome)=>Branch;
}

/** A local tree for one scope. Both the blind and informed policies share
 * transition kernels, never labels. No branch survives the decision. */
function tree(mass:FileSwitchingMass|TrackingArm, bits:boolean[], discount:number):Branch {
  const change=(1+bits.filter(Boolean).length)/(2+bits.length);
  const valid=Array.isArray(mass)?switchingBelief.probability(mass):trackingBelief.probability(mass);
  const goal=change*valid;
  const net=cost.benefit*goal-cost.reasoning-1000*cost.waitPerMs-cost.action-cost.verification-cost.failedGoal*(1-goal);
  const children:Branch[]=[];
  return {change,valid,goal,net,next(outcome) {
    if(children[outcome])return children[outcome];
    const observed=outcome>=Outcome.Invalid,hit=outcome===Outcome.Valid;
    const next=Array.isArray(mass)
      ?switchingBelief.project(observed?switchingBelief.condition(mass,hit):mass,discount)
      :trackingBelief.project(observed?trackingBelief.condition(mass,hit):mass,discount);
    return children[outcome]=tree(next,[...bits.slice(-31),outcome!==Outcome.Unchanged],discount);
  }};
}

type Law = readonly [number,number];

/** Expected successes at each subsequent window. Integrate over both
 * action choices and merge the common unchanged branch. For the unchosen
 * scope the host sees the change bit but cannot learn its validity. */
function continuation(a:Branch,b:Branch,horizon:number,laws:readonly Law[]) {
  const goals=new Float64Array(horizon);
  function visit(x:Branch,y:Branch,weight:number,depth:number) {
    const law=laws[Number(y.net>x.net)];
    goals[depth]+=weight*(law[0]*x.goal+law[1]*y.goal);
    if(depth+1===horizon)return;
    const xc=x.change, yc=y.change;
    const x0=x.next(Outcome.Unchanged), x1=x.next(Outcome.Hidden);
    const y0=y.next(Outcome.Unchanged), y1=y.next(Outcome.Hidden);
    visit(x0,y0,weight*(1-xc)*(1-yc),depth+1);
    visit(x0,y1,weight*law[0]*(1-xc)*yc,depth+1);
    visit(x1,y0,weight*law[1]*xc*(1-yc),depth+1);
    for(let label=Outcome.Invalid;label<=Outcome.Valid;label++){
      const px=weight*law[0]*xc*(label===Outcome.Valid?x.valid:1-x.valid);
      const py=weight*law[1]*yc*(label===Outcome.Valid?y.valid:1-y.valid);
      const observedX=x.next(label),observedY=y.next(label);
      visit(observedX,y0,px*(1-yc),depth+1);
      visit(observedX,y1,px*yc,depth+1);
      visit(x0,observedY,py*(1-xc),depth+1);
      visit(x1,observedY,py*xc,depth+1);
    }
  }
  visit(a,b,1,0);
  return goals;
}

function evidenceRoots(prior:CounterfactualDecisionReceipt,rows:readonly ScopeWindowEvidence[],
    remainingTasks:number,mode:'always'|'value') {
  const scopes=prior.candidates, behavior=prior.behaviorProbabilities;
  const evidence=prior.context.conditionalEvidence as FileTaskMemorySnapshot;
  if(!scopes||scopes.length!==2||scopes[0]===scopes[1]||!behavior||
      !Number.isSafeInteger(remainingTasks)||remainingTasks<1||remainingTasks>128||
      !['always','value'].includes(mode)||(evidence?.version!=='switching-task-evidence.v1'&&evidence?.version!=='tracking-task-evidence.v1')||
      !evidence.tick||evidence.taskAt!==(prior.context.windowStart??prior.at)||Object.keys(evidence.observed).length)
    throw Error('invalid multi-window evidence contract');
  new FileTaskMemory(scopes,{version:evidence.version,halfLifeTasks:evidence.halfLifeTasks}).restore(evidence);
  const eligible=rows.filter(r=>r.context==='file-task/1000'&&r.observedAt<=prior.at&&r.windowEnd-r.windowStart===1000)
    .sort((a,b)=>a.windowEnd-b.windowEnd||a.observedAt-b.observedAt||a.id.localeCompare(b.id));
  const raw=prior.context.rawPredictions as Record<string,number>;
  const conditional=prior.context.conditionalPredictions as Record<string,number>;
  const histories=scopes.map(s=>eligible.filter(r=>Object.hasOwn(r.changes,s)).slice(-32).map(r=>r.changes[s]));
  const roots=scopes.map((s,i)=>{
    if(histories[i].some(b=>typeof b!=='boolean'))throw Error('missing multi-window exposure');
    const root=tree(evidence.arms[s],histories[i],FILE_TASK_DISCOUNTS[evidence.halfLifeTasks-1]);
    if(root.change!==raw[s]||root.valid!==conditional[s]||root.goal!==prior.predictions[s])
      throw Error('multi-window forecast does not match original evidence');
    return root;
  });
  const laws=scopes.map(s=>{
    const p=fileActionDistribution(scopes,s).probabilities;
    return [p[scopes[0]],p[scopes[1]]] as const;
  });
  const law=laws[Number(roots[1].net>roots[0].net)];
  if(Object.keys(behavior).length!==2||scopes.some((s,i)=>behavior[s]!==law[i]))
    throw Error('unknown or inconsistent locked action law');

  return {roots,scopes,histories,laws,law};
}

/** Buy once, lock this action, then follow the actual epsilon policy without
 * further purchases in BOTH simulated branches. Total expectation integrates
 * the hidden label in the blind branch, which still learns its own outcomes.
 * This estimates a fixed continuation, not an optimal stopping bound. */
export function chooseMultiWindowEvidence(prior:CounterfactualDecisionReceipt,rows:readonly ScopeWindowEvidence[],
    remainingTasks:number,mode:'always'|'value') {
  const {roots,scopes,histories,laws,law}=evidenceRoots(prior,rows,remainingTasks,mode);
  const horizon=Math.min(4,remainingTasks-1);
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const current=roots[0].goal*law[0]+roots[1].goal*law[1];
  const predictions=Object.fromEntries(keys.map(k=>[k,current]));
  const stepGoalLift=Object.fromEntries(keys.map(k=>[k,Array<number>(horizon).fill(0)]));
  const extraLabelProbability=Object.fromEntries(keys.map(k=>[k,0]));
  if(horizon)for(const target of [0,1]){
    const {extra,stepGoalLift:lift}=labelLift(roots,laws,law,target,horizon);
    extraLabelProbability[keys[target+1]]=extra;
    stepGoalLift[keys[target+1]]=lift;
  }
  const predictedGain=Object.fromEntries(keys.map(k=>[k,k==='none'?0:
    (cost.benefit+cost.failedGoal)*stepGoalLift[k].reduce((a,b)=>a+b,0)-FILE_INFORMATION_COST]));
  const best=predictedGain[keys[2]]>predictedGain[keys[1]]+1e-12?keys[2]:keys[1];
  const selected=horizon&&(mode==='always'||predictedGain[best]>1e-12)?best:'none';
  return {selected,predictions,predictedGain,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    plan:{version:'four-successor-evidence.v1' as const,remainingTasks,horizon,stepGoalLift,extraLabelProbability,
      currentActionLocked:true,consumer:'full-label-learning',continuation:'no-further-inspections',
      windowChanges:Object.fromEntries(scopes.map((s,i)=>[s,histories[i]])),returnBoundClaimed:false}};
}

const visible = [Outcome.Unchanged, Outcome.Invalid, Outcome.Valid] as const;
const tolerance = 1e-12;
const valuePerGoal = cost.benefit + cost.failedGoal;

function likelihood(b:Branch, outcome:Outcome) {
  if(outcome===Outcome.Unchanged)return 1-b.change;
  return b.change*(outcome===Outcome.Valid?b.valid:1-b.valid);
}

function labelLift(roots:readonly Branch[],laws:readonly Law[],law:Law,target:number,horizon:number){
  const q=roots[target], other=roots[1-target];
  // The only informative case is a changed query scope distinct from
  // this window's action. Duplicate observations are already credited.
  const extra=law[1-target]*q.change;
  const stepGoalLift=Array<number>(horizon).fill(0);
  const outcomes:readonly [Outcome,number][]=[
    [Outcome.Unchanged,1-other.change],
    [Outcome.Invalid,other.change*(1-other.valid)],
    [Outcome.Valid,other.change*other.valid],
  ];
  for(const [outcome,mass] of outcomes){
    const action=other.next(outcome);
    const value=(code:Outcome)=>target===0
      ?continuation(q.next(code),action,horizon,laws)
      :continuation(action,q.next(code),horizon,laws);
    const blind=value(Outcome.Hidden), miss=value(Outcome.Invalid), hit=value(Outcome.Valid);
    for(let t=0;t<horizon;t++){
      stepGoalLift[t]+=extra*mass*((1-q.valid)*miss[t]+q.valid*hit[t]-blind[t]);
    }
  }
  const gain=valuePerGoal*stepGoalLift.reduce((a,b)=>a+b,0)-FILE_INFORMATION_COST;
  return {gain,stepGoalLift,extra};
}

/** Read only the alternative missing from four consecutive conditional
 * verdicts. The wait comparator has the SAME endpoint as buying now.
 * It can buy once at t+1, or never. Replanning is not an optimality proof. */
export function chooseNeglectedEvidence(prior:CounterfactualDecisionReceipt,rows:readonly ScopeWindowEvidence[],
    remainingTasks:number,mode:'always'|'value',prefix:readonly FileChangeRecord[]){
  const {roots,scopes,histories,laws,law}=evidenceRoots(prior,rows,remainingTasks,mode);
  const horizon=Math.min(4,remainingTasks-1);
  const incumbent=Number(law[1]>law[0]), target=1-incumbent;
  const recent=prefix.slice(-4);
  const enabled=horizon>0&&recent.length===4&&recent.every(r=>r.applied&&
    r.decision.chosenModel===scopes[incumbent]&&r.verdict?.conditionalEligible&&
    r.observation&&r.observation.at<=prior.at&&r.observation.at<=r.task.deadlineAt);
  const current=roots[0].goal*law[0]+roots[1].goal*law[1];
  const predictions:Record<string,number>={none:current},predictedGain:Record<string,number>={none:0};
  const value=enabled?labelLift(roots,laws,law,target,horizon):null;
  let wait=0,spend=0;
  if(enabled&&horizon>1){
    // The gate survives only if today's actual action supplies another
    // incumbent label. Observe the other change bit, never its validity.
    const a=roots[incumbent],b=roots[target];
    for(const label of [Outcome.Invalid,Outcome.Valid]){
      for(const bit of [Outcome.Unchanged,Outcome.Hidden]){
        const x=a.next(label),y=b.next(bit);
        const next=incumbent?[y,x]:[x,y];
        const preferred=Number(next[1].net>next[0].net);
        if(preferred!==incumbent)continue;
        const later=labelLift(next,laws,laws[preferred],target,horizon-1);
        if(later.gain<=tolerance)continue;
        const probability=law[incumbent]*likelihood(a,label)*(bit===Outcome.Hidden?b.change:1-b.change);
        wait+=probability*later.gain;
        spend+=probability;
      }
    }
  }
  const key='inspect:'+scopes[target];
  if(value){
    predictions[key]=current;
    predictedGain[key]=value.gain-wait;
  }
  const selected=value&&(mode==='always'||value.gain>wait+tolerance)?key:'none';
  return {selected,predictions,predictedGain,probabilities:Object.fromEntries(Object.keys(predictions).map(k=>[k,Number(k===selected)])),
    plan:{version:'neglected-evidence.v1' as const,remainingTasks,horizon,enabled,preferred:scopes[incumbent],
      sources:recent.map(r=>r.decision.id),currentActionLocked:true,returnBoundClaimed:false,
      buyGain:value?.gain??null,waitOption:value?wait:null,waitSpendProbability:value?spend:null,
      extraLabelProbability:value?.extra??null,stepGoalLift:value?.stepGoalLift??[],
      windowChanges:Object.fromEntries(scopes.map((s,i)=>[s,histories[i]]))}};
}

export type ResponsiveRead = 'responsive-audit.v1' | 'responsive-retain.v1' | 'responsive-lock.v1';

export function isResponsiveRead(rule: unknown): rule is ResponsiveRead {
  return rule==='responsive-audit.v1'||rule==='responsive-retain.v1'||rule==='responsive-lock.v1';
}

/** Conditional on a distinct paid label. The environment still evolves
 * under that observation when an actor suppresses it. Both controllers
 * receive their own future action feedback. Only the queried arm can
 * differ between the two filters. Each continuation has at most 4 steps. */
function paidTail(full: Branch, shadow: Branch, other: Branch, target: number, h: number,
    laws: readonly Law[], f=1, s=1, retired=false): [number,number] {
  const preferred=(q:Branch)=>target===0?Number(other.net>q.net):Number(q.net>other.net);
  const factual=preferred(full), omitted=preferred(shadow);
  const reason=readInfluence('audited-read.v1',false,retired,f,s,omitted===target&&factual!==target);
  const actor=laws[reason==='use'?factual:omitted][target], blind=laws[omitted][target];
  const now=(p:number)=>p*full.goal+(1-p)*other.goal;
  if(h===1)return [now(actor),now(blind)];

  // Integrate only what each action reveals. The unchosen file contributes
  // its change bit, never the hidden validity of a changed revision.
  let take=0,skip=0,blindTake=0,blindSkip=0;
  for(const outcome of visible){
    const p=likelihood(full,outcome), q=likelihood(other,outcome);
    const nextF=outcome===Outcome.Unchanged?f:f*(outcome===Outcome.Valid?full.valid:1-full.valid);
    const nextS=outcome===Outcome.Unchanged?s:s*(outcome===Outcome.Valid?shadow.valid:1-shadow.valid);
    for(const bit of [Outcome.Unchanged,Outcome.Hidden]){
      const whenTarget=p*(bit===Outcome.Hidden?other.change:1-other.change);
      const whenOther=q*(bit===Outcome.Hidden?full.change:1-full.change);
      const [a,b]=paidTail(full.next(outcome),shadow.next(outcome),other.next(bit),target,h-1,
        laws,nextF,nextS,retired||nextF<nextS);
      const [c,d]=paidTail(full.next(bit),shadow.next(bit),other.next(outcome),target,h-1,laws,f,s,retired);
      take+=whenTarget*a;blindTake+=whenTarget*b;
      skip+=whenOther*c;blindSkip+=whenOther*d;
    }
  }
  return [now(actor)+actor*take+(1-actor)*skip,now(blind)+blind*blindTake+(1-blind)*blindSkip];
}

interface OptionNode {
  baseline:number; // expected goals if the read is never used
  option:number;   // additional credits with the read still available
  spend:number;    // probability the read is eventually used
}

/** Exact finite-window stopping inside the switching model. The continuation
 * after a purchase has no budget. Waiting retains the choice conditional on
 * the action's feedback, without revealing the unselected validity. */
function stop(a:Branch,b:Branch,h:number,laws:readonly Law[],audit=false) {
  const prior=laws[Number(b.net>a.net)];
  // The action sampler after observation compares success probabilities
  // directly. The other file keeps its prior until action feedback.
  const afterA=[laws[Number(b.goal>0)],laws[Number(b.goal>1)]];
  const afterB=[laws[Number(0>a.goal)],laws[Number(1>a.goal)]];
  const immediate=[
    prior[0]*a.goal+prior[1]*b.goal,
    a.goal*(afterA[1][0]+afterA[1][1]*b.goal)+(1-a.goal)*afterA[0][1]*b.goal,
    b.goal*(afterB[1][1]+afterB[1][0]*a.goal)+(1-b.goal)*afterB[0][0]*a.goal,
  ];
  const goals=immediate.slice();
  const omission=immediate.slice();
  let waitOption=0,waitSpendProbability=0;
  if(h>1){
    // At most 11 distinct no-read observations plus 4 states with
    // both changed labels visible. Share subtrees within this node only.
    const cache:OptionNode[]=[];
    function child(x:Outcome,y:Outcome):OptionNode {
      const i=4*x+y;
      if(cache[i])return cache[i];
      const left=a.next(x),right=b.next(y);
      if(x>=Outcome.Invalid && y>=Outcome.Invalid){
        const base=continuation(left,right,h-1,laws).reduce((s,v)=>s+v,0);
        return cache[i]={baseline:base,option:0,spend:0};
      }
      return cache[i]=stop(left,right,h-1,laws,audit);
    }
    for(const x of visible)for(const y of visible){
      const p=likelihood(a,x)*likelihood(b,y);
      const chooseA=child(x,y===Outcome.Unchanged?y:Outcome.Hidden);
      const chooseB=child(x===Outcome.Unchanged?x:Outcome.Hidden,y);
      const qa=afterA[Number(x===Outcome.Valid)], qb=afterB[Number(y===Outcome.Valid)];
      goals[0]+=p*(prior[0]*chooseA.baseline+prior[1]*chooseB.baseline);
      if(audit){
        const [readA,omitA]=x===Outcome.Unchanged?[chooseB.baseline,chooseB.baseline]:
          paidTail(a.next(x),a.next(Outcome.Hidden),b.next(y),0,h-1,laws);
        const [readB,omitB]=y===Outcome.Unchanged?[chooseA.baseline,chooseA.baseline]:
          paidTail(b.next(y),b.next(Outcome.Hidden),a.next(x),1,h-1,laws);
        goals[1]+=p*(qa[0]*chooseA.baseline+qa[1]*readA);
        goals[2]+=p*(qb[0]*readB+qb[1]*chooseB.baseline);
        omission[1]+=p*(qa[0]*chooseA.baseline+qa[1]*omitA);
        omission[2]+=p*(qb[0]*omitB+qb[1]*chooseB.baseline);
      }else{
        const both=child(x,y);
        goals[1]+=p*(qa[0]*chooseA.baseline+qa[1]*both.baseline);
        goals[2]+=p*(qb[0]*both.baseline+qb[1]*chooseB.baseline);
      }
      waitOption+=p*(prior[0]*chooseA.option+prior[1]*chooseB.option);
      waitSpendProbability+=p*(prior[0]*chooseA.spend+prior[1]*chooseB.spend);
    }
  }
  const gain=goals.map((v,i)=>i===0?0:valuePerGoal*(v-goals[0])-FILE_INFORMATION_COST);
  const best=gain[2]>gain[1]+tolerance?2:1;
  const buy=gain[best]>waitOption+tolerance;
  return {baseline:goals[0],option:buy?gain[best]:waitOption,spend:buy?1:waitSpendProbability,
    immediate,goals,omission,gain,best,waitOption,waitSpendProbability};
}

export type FileStoppingRule = 'one-read-stopping.v1'|'one-read-consume.v1'|ResponsiveRead;

export function chooseStoppingInspection(prior:CounterfactualDecisionReceipt,rows:readonly ScopeWindowEvidence[],
    remainingTasks:number,rule:FileStoppingRule) {
  const {roots,scopes,histories,laws}=evidenceRoots(prior,rows,remainingTasks,'value');
  const horizon=Math.min(5,remainingTasks);
  const responsive=isResponsiveRead(rule);
  const v=stop(roots[0],roots[1],horizon,laws,responsive);
  const keys=['none',...scopes.map(s=>'inspect:'+s)];
  const named=(xs:number[])=>Object.fromEntries(keys.map((k,i)=>[k,xs[i]]));
  // The consume control sees the same projections but ignores only the
  // option to defer. Neither rule can spend a second read.
  const threshold=rule==='one-read-consume.v1'?0:v.waitOption;
  const selected=v.gain[v.best]>threshold+tolerance?keys[v.best]:keys[0];
  const locked=rule==='responsive-lock.v1';
  const details=responsive?{
    quotePolicy:'responsive-audit.v1',referenceImmediate:named(v.immediate),
    omissionGoals:named([v.baseline,v.omission[1],v.omission[2]]),
    creditComponents:Object.fromEntries(keys.slice(1).map((key,j)=>{
      const i=j+1,current=valuePerGoal*(v.immediate[i]-v.immediate[0]);
      return [key,{current,actionFeedback:valuePerGoal*(v.omission[i]-v.baseline)-current,
        label:valuePerGoal*(v.goals[i]-v.omission[i])}];
    }))
  }:{};
  return {selected,predictions:named(locked?v.immediate.map(()=>v.immediate[0]):v.immediate),predictedGain:named(v.gain.map((g,i)=>i?g-threshold:0)),
    probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)])),
    plan:{version:rule,remainingTasks,horizon,noReadGoals:v.baseline,expectedGoals:named(v.goals),
      buyGain:named(v.gain),waitOption:v.waitOption,waitSpendProbability:v.waitSpendProbability,
      threshold,currentActionLocked:locked,consumer:responsive&&rule!=='responsive-retain.v1'?'audited-read.v1':'full-label-learning',
      ...details,returnBoundClaimed:false,
      windowChanges:Object.fromEntries(scopes.map((s,i)=>[s,histories[i]]))}};
}

export type FileReferenceRule = AuditRule|SuffixRule|'reference-read.v1'|'reference-ungated.v1'|'reference-all.v1';

/** For the preferred file a paid redirect can only replace a failing
 * reference action. The reference label is then available from the read.
 * With stable revisions, future control beliefs match those without a buy.
 * The all-label ablation uses identical quotes but updates both scopes. */
function referenceOpportunity(a:Branch,b:Branch,h:number,laws:readonly Law[]) {
  const preferred=Number(b.net>a.net);
  const prior=laws[preferred], failure=laws[1-preferred];
  const selected=preferred?b:a, other=preferred?a:b;
  const now=prior[0]*a.goal+prior[1]*b.goal;
  const redirect=prior[preferred]-failure[preferred];
  const lift=redirect*(1-selected.goal)*other.goal;
  const gain=valuePerGoal*lift-FILE_INFORMATION_COST;
  let wait=0,spend=0;
  if(h>1){
    // Integrate the action actually observed when the purchase is deferred.
    // The unselected scope reveals a change bit, never the hidden label.
    function branch(x:Outcome,y:Outcome,p:number){
      const next=referenceOpportunity(a.next(x),b.next(y),h-1,laws);
      wait+=p*next.option;
      spend+=p*next.spend;
    }
    branch(Outcome.Unchanged,Outcome.Unchanged,(1-a.change)*(1-b.change));
    for(const outcome of visible){
      const pa=prior[0]*likelihood(a,outcome),pb=prior[1]*likelihood(b,outcome);
      if(outcome!==Outcome.Unchanged){
        branch(outcome,Outcome.Unchanged,pa*(1-b.change));
        branch(Outcome.Unchanged,outcome,pb*(1-a.change));
      }
      branch(outcome,Outcome.Hidden,pa*b.change);
      branch(Outcome.Hidden,outcome,pb*a.change);
    }
  }
  const buy=gain>wait+tolerance;
  return {preferred,now,lift,gain,wait,waitSpend:Math.min(1,spend),buy,
    option:buy?gain:wait,spend:buy?1:Math.min(1,spend)};
}

export function chooseReferenceInspection(prior:CounterfactualDecisionReceipt,rows:readonly ScopeWindowEvidence[],
    remainingTasks:number,rule:FileReferenceRule,missDecisionId:string|null){
  const {roots,scopes,histories,laws,law}=evidenceRoots(prior,rows,remainingTasks,'value');
  const horizon=Math.min(5,remainingTasks);
  const enabled=isSuffixRule(rule)||rule==='reference-ungated.v1'||missDecisionId!==null;
  const v=enabled?referenceOpportunity(roots[0],roots[1],horizon,laws):null;
  const preferred=scopes[Number(law[1]>law[0])];
  const key='inspect:'+preferred;
  const predictions:Record<string,number>={none:law[0]*roots[0].goal+law[1]*roots[1].goal};
  const predictedGain:Record<string,number>={none:0};
  if(v){
    predictions[key]=v.now+v.lift;
    predictedGain[key]=v.gain-v.wait;
  }
  const selected=v?.buy?key:'none';
  return {selected,predictions,predictedGain,probabilities:Object.fromEntries(Object.keys(predictions).map(k=>[k,Number(k===selected)])),
    plan:{version:rule,remainingTasks,horizon,preferred,enabled,missDecisionId,
      buyGain:v?.gain??null,waitOption:v?.wait??null,waitSpendProbability:v?.waitSpend??null,
      ...(isSuffixRule(rule)?{quotePolicy:'reference-ungated.v1',suffixWindows:isViabilityRule(rule)?4:2,
        condition:'verified-rescue',guard:rule==='reference-suffix.v1'||rule==='reference-viable.v1'}:{}),
      consumer:isSuffixRule(rule)?rule:rule==='reference-all.v1'?'all-labels':'reference-only',returnBoundClaimed:false,
      windowChanges:Object.fromEntries(scopes.map((s,i)=>[s,histories[i]]))}};
}
