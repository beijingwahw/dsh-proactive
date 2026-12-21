import type {FileInformationLearning} from './file-change-learner.js';
import type {FileInformationPolicy} from './file-information-policy.js';
import {fileActionDistribution,type FileActionSampling} from './file-action-sampling.js';
export interface FilePlanningScenario {changed:Record<string,boolean>;accepted:Record<string,boolean>;observedScopes:string[];actionScope?:string}
export interface FilePlanningProjection {predictions:Record<string,number>;probabilities:Record<string,number>}
export interface FileLookaheadInput extends FilePlanningProjection {
  change:Record<string,number>;acceptance:Record<string,number>;baselineAccepted:Record<string,boolean>;
  cost:number;mode:FileInformationPolicy;horizon:1|2;remainingTasks:number;draw?:number;
  /** Remaining attempts in one host-owned durable domain, including this task. */
  informationRemaining?:number;
  evidenceDiagnostics?:boolean;
  informationTiming?:'budget-paced.v1';
  actionSampling?:FileActionSampling;
  informationLearning?:FileInformationLearning;
}
/** A bounded rollout, not a Bayes-optimal solver or a return bound. Enumerate
 * unchanged / changed-invalid / changed-valid for two independent scopes.
 * Current action and query observations update an isolated copy of the REAL
 * learner. The legacy continuation makes no query; with an explicit shared
 * allowance the terminal policy can query only within its remaining attempts.
 * No-query also learns from its action; query/action duplicate labels count once.
 * Future forecasts remain model predictions, never goal or execution evidence. */
export function chooseFileLookahead(input:FileLookaheadInput,project:(scenario:FilePlanningScenario)=>FilePlanningProjection){
  const scopes=Object.keys(input?.predictions??{});
  const numeric=(v:Record<string,number>|undefined)=>{if(!v||Object.keys(v).join('\0')!==scopes.join('\0')||Object.values(v).some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1))throw new Error('invalid planning probabilities');};
  const distribution=(v:Record<string,number>|undefined)=>{numeric(v);if(Math.abs(Object.values(v!).reduce((a,b)=>a+b,0)-1)>1e-12)throw new Error('unknown planning policy probability');};
  if(scopes.length!==2||![1,2].includes(input.horizon)||!Number.isSafeInteger(input.remainingTasks)||input.remainingTasks<1||input.remainingTasks>128
    ||input.informationRemaining!==undefined&&(!Number.isSafeInteger(input.informationRemaining)||input.informationRemaining<0||input.informationRemaining>128)
    ||input.evidenceDiagnostics!==undefined&&typeof input.evidenceDiagnostics!=='boolean'
    ||input.informationLearning!==undefined&&(input.informationLearning!=='action-only-feedback.v1'||input.actionSampling!=='epsilon-uniform-48.v1')
    ||input.actionSampling!==undefined&&input.actionSampling!=='epsilon-uniform-48.v1'
    ||input.informationTiming!==undefined&&(input.informationTiming!=='budget-paced.v1'||input.informationRemaining===undefined||input.mode==='randomized'
      ||typeof input.draw!=='number'||!Number.isFinite(input.draw)||input.draw<0||input.draw>=1||!Number.isSafeInteger(input.draw*2**48))
    ||!Number.isFinite(input.cost)||input.cost<0||!['none','value','always','randomized'].includes(input.mode)
    ||input.mode==='randomized'&&(typeof input.draw!=='number'||!Number.isFinite(input.draw)||input.draw<0||input.draw>=1))throw new Error('invalid bounded file planning contract');
  for(const v of [input.predictions,input.change,input.acceptance])numeric(v);distribution(input.probabilities);
  if(!input.baselineAccepted||Object.keys(input.baselineAccepted).join('\0')!==scopes.join('\0')||Object.values(input.baselineAccepted).some(v=>typeof v!=='boolean'))throw new Error('missing known baseline acceptance');
  for(const s of scopes)if(Math.abs(input.predictions[s]-input.change[s]*input.acceptance[s])>1e-12)throw new Error('planning decomposition contradicts original forecast');
  const epsilon=(ps:Record<string,number>)=>{const best=scopes.reduce((a,b)=>ps[b]>ps[a]?b:a);return input.actionSampling?fileActionDistribution(scopes,best).probabilities:Object.fromEntries(scopes.map(s=>[s,.05+(s===best?.9:0)]));};
  const grid=2**48,pace=(budget:number,tasks:number)=>Math.floor(Math.min(1,budget/tasks)*grid)/grid;
  const effectiveHorizon=Math.min(input.horizon,input.remainingTasks,input.informationRemaining===0?1:2),keys=['none',...(input.informationRemaining===0?[]:scopes.map(s=>'inspect:'+s))],predictions=Object.fromEntries(keys.map(k=>[k,0])),continuationGoal={...predictions},continuationQueries={...predictions},cache=new Map<string,FilePlanningProjection>();
  const additionalLabelProbability={...predictions},nextNoQueryPolicyTVFromAdditionalLabel={...predictions},nextNoQueryForecastMeanAbsoluteChange={...predictions},nextNoQueryActionProbabilities=Object.fromEntries(keys.map(k=>[k,Object.fromEntries(scopes.map(s=>[s,0]))]));
  const projection=(state:number,changed:Record<string,boolean>,accepted:Record<string,boolean>,observedScopes:string[],actionScope:string)=>{
    if(input.informationLearning)observedScopes=observedScopes.filter(s=>s===actionScope);
    const id=`${state}/${observedScopes.join(',')}`;let next=cache.get(id);
    if(next===undefined){if(cache.size>=27)throw new Error('planning projection limit exceeded');next=project({changed:{...changed},accepted:{...accepted},observedScopes:[...observedScopes],...(input.informationLearning?{actionScope}:{})});numeric(next?.predictions);distribution(next?.probabilities);cache.set(id,next);}return next;
  };
  const terminal=(next:FilePlanningProjection,remaining:number|undefined)=>{
    const none=scopes.reduce((n,s)=>n+next.predictions[s]*next.probabilities[s],0);
    if(remaining===undefined||remaining===0||input.mode==='none')return {goal:none,queries:0};
    const values=scopes.map(scope=>{const p=next.predictions[scope];let goal=0;for(const [label,mass]of [[1,p],[0,1-p]]){const ps={...next.predictions,[scope]:label},b=epsilon(ps);goal+=mass*scopes.reduce((n,s)=>n+ps[s]*b[s],0);}return goal;});
    const best=Math.max(...values),eligible=input.mode!=='value'||10.5*(best-none)>input.cost;
    const queryChance=input.informationTiming?(eligible?pace(remaining,input.remainingTasks-1):0):input.mode==='randomized'?.5:eligible?1:0;
    return {goal:(1-queryChance)*none+queryChance*best,queries:queryChance};
  };
  for(let state=0;state<9;state++){
    const codes=[state%3,Math.floor(state/3)],changed:Record<string,boolean>={},accepted:Record<string,boolean>={};let mass=1;
    for(const [i,s]of scopes.entries()){const c=codes[i],pc=input.change[s],pa=input.acceptance[s];mass*=c===0?1-pc:c===1?pc*(1-pa):pc*pa;changed[s]=c!==0;accepted[s]=c===0?input.baselineAccepted[s]:c===2;}
    if(mass===0)continue;
    for(const key of keys){const query=key==='none'?undefined:key.slice(8),ps={...input.predictions};if(query)ps[query]=Number(changed[query]&&accepted[query]);const behavior=query?epsilon(ps):input.probabilities;
      for(const chosen of scopes){const weight=mass*behavior[chosen];if(weight===0)continue;predictions[key]+=weight*Number(changed[chosen]&&accepted[chosen]);
        const extra=!!query&&changed[query]&&query!==chosen;if(input.evidenceDiagnostics&&extra)additionalLabelProbability[key]+=weight;
        if(effectiveHorizon===1)continue;
        // Preserve the live learner's query-then-action update order as well as
        // deduplication; calibration need not be invariant to event ordering.
        const observedScopes=[...new Set([...(query?[query]:[]),chosen])].filter(s=>changed[s]),next=projection(state,changed,accepted,observedScopes,chosen);
        if(input.evidenceDiagnostics){
          for(const s of scopes)nextNoQueryActionProbabilities[key][s]+=weight*next.probabilities[s];
          if(extra){
            // Hold the realised world and selected action fixed. Only remove
            // the extra query label; action feedback remains available.
            const actionOnly=projection(state,changed,accepted,changed[chosen]?[chosen]:[],chosen);
            for(const s of scopes){nextNoQueryPolicyTVFromAdditionalLabel[key]+=weight*Math.abs(next.probabilities[s]-actionOnly.probabilities[s])/2;nextNoQueryForecastMeanAbsoluteChange[key]+=weight*Math.abs(next.predictions[s]-actionOnly.predictions[s])/scopes.length;}
          }
        }
        const future=terminal(next,input.informationRemaining===undefined?undefined:input.informationRemaining-Number(!!query));
        continuationGoal[key]+=weight*future.goal;continuationQueries[key]+=weight*future.queries;
      }
    }
  }
  const currentNet=Object.fromEntries(keys.map(k=>[k,10.5*predictions[k]-2.2-(k==='none'?0:input.cost)])),continuationNet=Object.fromEntries(keys.map(k=>[k,effectiveHorizon===2?10.5*continuationGoal[k]-2.2-continuationQueries[k]*input.cost:0]));
  const totalNet=Object.fromEntries(keys.map(k=>[k,currentNet[k]+continuationNet[k]])),predictedGain=Object.fromEntries(keys.map(k=>[k,totalNet[k]-totalNet.none]));
  const best=keys.slice(1).reduce((a,b)=>a==='none'||predictedGain[b]>predictedGain[a]+(input.informationTiming?1e-12:0)?b:a,'none');
  const eligible=keys.length>1&&input.mode!=='none'&&(input.mode!=='value'||predictedGain[best]>0),queryProbability=input.informationTiming&&eligible?pace(input.informationRemaining!,input.remainingTasks):0;
  const selected=input.informationTiming?(input.draw!<queryProbability?best:'none'):keys.length===1?'none':input.mode==='randomized'?(input.draw!<.5?'none':best):!eligible?'none':best;
  const probabilities=Object.fromEntries(keys.map(k=>[k,input.informationTiming?(k==='none'?1-queryProbability:k===best?queryProbability:0):keys.length===1?1:input.mode==='randomized'?(k==='none'||k===best?.5:0):k===selected?1:0]));
  return {selected,predictions,probabilities,predictedGain,plan:{version:'file-learning-rollout.v1' as const,effectiveHorizon,remainingTasks:input.remainingTasks,projectionCount:cache.size,projectionLimit:27,
    ...(input.informationLearning?{informationLearning:input.informationLearning}:{}),
    ...(input.actionSampling?{actionSampling:input.actionSampling}:{}),
    continuation:input.informationRemaining===undefined?'one-no-query-task-after-current-learning' as const:'one-step-policy-with-remaining-query-budget' as const,worldAssumption:'independent scope change and conditional acceptance, fixed verification availability' as const,continuationGoal,currentNet,continuationNet,totalNet,returnBoundClaimed:false as const,
    ...(input.informationTiming?{pacing:{version:input.informationTiming,remainingTasks:input.remainingTasks,remainingQueries:input.informationRemaining!,bestQuery:best,gatePassed:eligible,threshold:queryProbability*grid,grid,queryProbability,tieTolerance:1e-12,optimalityClaimed:false as const}}:{}),
    ...(input.evidenceDiagnostics?{evidence:{version:'file-marginal-evidence.v1' as const,scope:'same-world-and-selected-action; extra-query-label-only' as const,additionalLabelProbability,
      nextNoQueryPolicyTVFromAdditionalLabel:effectiveHorizon===2?nextNoQueryPolicyTVFromAdditionalLabel:null,nextNoQueryForecastMeanAbsoluteChange:effectiveHorizon===2?nextNoQueryForecastMeanAbsoluteChange:null,
      nextNoQueryActionProbabilities:effectiveHorizon===2?nextNoQueryActionProbabilities:null,policyBenefitClaimed:false as const}}:{}),
    ...(input.informationRemaining===undefined?{}:{informationRemaining:input.informationRemaining,continuationQueries,planningScope:'at-most-two-tasks-with-a-myopic-terminal-policy' as const})}};
}
