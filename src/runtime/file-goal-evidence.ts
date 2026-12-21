import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {isDeepStrictEqual} from 'node:util';
import {goalPolicyFingerprint,type GoalEvidenceProvider,type GoalEvidenceVerdict} from '../policy/goal-evidence.js';
import type {Policy} from '../policy/policy-types.js';

export const FILE_POLICY_SUITE_METRIC=Object.freeze({id:'file-fixed-suite-net.v1',unit:'work-credit',aggregation:'sum-per-fixed-suite' as const,negativeValue:'verified benefit minus declared action, query, verification, failure and whole-task CPU/wall costs'});
export interface FilePolicySuitePlan {
  version:'file-policy-suite.v1';id:string;registeredAt:number;validUntil:number;phase:'admission'|'promotion';classification:string;
  candidate:{id:string;fingerprint:string;definitionHash:string;information:string};baseline:{id:string;fingerprint:string;definitionHash:string;information:string};
  scopes:string[];minimumNetGain:number;
  budget:{cpuMs:number;wallMs:number;credits:number;queryAttempts:number;actionAttempts:number;modelTokens:number};
  tasks:Array<{id:string;candidateTaskId:string;baselineTaskId:string;initial:Record<string,string>;final:Record<string,string>}>;
}
const sha=(x:string|Buffer)=>createHash('sha256').update(x).digest('hex');
const assert=(condition:unknown,message:string)=>{if(!condition)throw new Error(`file goal evidence: ${message}`);};
const same=(a:unknown,b:unknown,message:string)=>assert(isDeepStrictEqual(a,b),message);
function readJSON(file:string):any {assert(fs.statSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink()&&fs.statSync(file).size<24*1024*1024,'bounded local evidence file');return JSON.parse(fs.readFileSync(file,'utf8'));}
function valid(bytes:Buffer){try{const v=JSON.parse(bytes.toString('utf8'));return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='revision,schema,unit,value'&&v.schema==='config.v1'&&v.unit==='ms'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&typeof v.value==='number'&&Number.isFinite(v.value)&&v.value>=0&&v.value<=1000;}catch{return false;}}
/** Independent acceptance verifier: intentionally imports no domain verifier,
 * learner, world predictor, information selector, meter or agent reward function.
 * Paths are host configured. Each fixed task has its own local input/artifacts.
 * This is a fixed-suite operational gate, not evidence of population superiority. */
export class FileGoalEvidenceProvider implements GoalEvidenceProvider {
  readonly metric=FILE_POLICY_SUITE_METRIC;
  private paths:Record<'admission'|'promotion',string>;
  constructor(paths:{admission:string;promotion:string}){this.paths={admission:path.resolve(paths.admission),promotion:path.resolve(paths.promotion)};}
  /** Host registration must precede collecting this suite. Its retained copy
   * prevents changing thresholds, labels or membership after seeing outcomes. */
  registerPlan(input:FilePolicySuitePlan):void {
    const plan=structuredClone(input);assert(plan&&['admission','promotion'].includes(plan.phase),'registration phase');
    const directory=this.paths[plan.phase],file=path.join(directory,'plan.json'),registered=path.join(directory,'registration.json');
    if(fs.existsSync(registered)){const saved=readJSON(registered);same(saved.plan,plan,'registered fixed plan is immutable');same(readJSON(file),plan,'registered plan copy');return;}
    assert(!fs.existsSync(path.join(directory,'cases')),'plan must be registered before any suite collection');
    const at=Date.now();assert(Number.isSafeInteger(plan.registeredAt)&&plan.registeredAt<=at,'host registration time');
    assert(Number.isSafeInteger(plan.validUntil)&&plan.validUntil>at,'fixed acceptance evidence validity');
    fs.mkdirSync(directory,{recursive:true});const write=(target:string,data:unknown)=>{const fd=fs.openSync(target,'wx');try{fs.writeFileSync(fd,JSON.stringify(data));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
    if(fs.existsSync(file))same(readJSON(file),plan,'existing plan differs');else write(file,plan);
    write(registered,{version:'file-policy-registration.v1',at,plan,digest:sha(JSON.stringify(plan))});
  }
  evaluate(candidate:Policy,baseline:Policy,phase:'admission'|'promotion'):GoalEvidenceVerdict {
    const directory=this.paths[phase],planPath=path.join(directory,'plan.json');
    const unavailable=(reason:string,digest='0'.repeat(64),id=`missing-${phase}`):GoalEvidenceVerdict=>({evidenceId:id,phase,status:'unidentifiable',candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),metric:this.metric,
      scope:'fixed-task-suite',evidenceDigest:digest,reason,window:{start:0,end:0},decisionIds:[],budgetVerified:false});
    if(!fs.existsSync(planPath))return unavailable('fixed task plan is unavailable');
    const plan=readJSON(planPath) as FilePolicySuitePlan,digests:string[]=[sha(fs.readFileSync(planPath))];
    const registrationFile=path.join(directory,'registration.json');
    if(!fs.existsSync(registrationFile))return unavailable('host registration is missing; post-hoc suite cannot authorize policy activation',sha(digests.join('|')),plan.id);
    const registration=readJSON(registrationFile);same(registration.plan,plan,'fixed acceptance plan changed after registration');
    assert(registration.version==='file-policy-registration.v1'&&Number.isSafeInteger(registration.at)&&registration.at>=plan.registeredAt&&registration.digest===sha(JSON.stringify(plan)),'original host registration');digests.push(sha(fs.readFileSync(registrationFile)));
    assert(plan.version==='file-policy-suite.v1'&&typeof plan.id==='string'&&/^[a-zA-Z0-9._-]{1,100}$/.test(plan.id)&&plan.phase===phase,'plan identity or phase');
    assert(Number.isSafeInteger(plan.registeredAt)&&plan.registeredAt>=0&&typeof plan.classification==='string'&&!!plan.classification,'pre-registration and classification');
    assert(Number.isSafeInteger(plan.validUntil)&&plan.validUntil>registration.at,'declared evidence validity');
    if(Date.now()>plan.validUntil)return unavailable('fixed acceptance evidence expired; fresh independent verification is required',sha(digests.join('|')),plan.id);
    assert(Array.isArray(plan.scopes)&&plan.scopes.length>=2&&plan.scopes.length<=16&&new Set(plan.scopes).size===plan.scopes.length&&plan.scopes.every(s=>/^[a-z][a-z0-9_-]{0,31}$/.test(s)),'scope allowlist');
    assert(Array.isArray(plan.tasks)&&plan.tasks.length>=1&&plan.tasks.length<=128&&new Set(plan.tasks.map(t=>t.id)).size===plan.tasks.length&&plan.tasks.every(t=>/^[a-zA-Z0-9._-]{1,64}$/.test(t.id)),'fixed tasks');
    assert(Number.isFinite(plan.minimumNetGain)&&plan.minimumNetGain>=0,'declared minimum gain');
    same(plan.budget,{cpuMs:500,wallMs:3000,credits:3.3,queryAttempts:1,actionAttempts:1,modelTokens:0},'identical fixed resource budget');
    for(const [role,policy]of [['candidate',candidate],['baseline',baseline]] as const){const p=plan[role];assert(p.id===policy.id&&p.fingerprint===goalPolicyFingerprint(policy)&&/^[a-f0-9]{64}$/.test(p.definitionHash)&&['none','value','always','randomized'].includes(p.information),'original policy binding');}
    for(const task of plan.tasks)for(const role of ['candidate','baseline'])for(const name of ['before-information.json','before-action.json','result.json','state.json']){
      if(!fs.existsSync(path.join(directory,'cases',task.id,role,name)))return unavailable('incomplete fixed task evidence; no complete-case filtering',sha(digests.join('|')),plan.id);
    }
    let start=Infinity,end=0,budgetVerified=true;const ids:string[]=[],totals={candidate:0,baseline:0};
    for(const task of plan.tasks){
      for(const inventory of [task.initial,task.final]){same(Object.keys(inventory).sort(),[...plan.scopes].sort(),'fixed source inventory');for(const value of Object.values(inventory)){assert(typeof value==='string'&&value.length<90000,'bounded source bytes');same(Buffer.from(value,'base64').toString('base64'),value,'canonical source encoding');}}
      for(const role of ['candidate','baseline'] as const){
        const root=path.join(directory,'cases',task.id,role),binding=plan[role],names=['before-information.json','before-action.json','result.json','state.json'];
        const [pre,action,post,state]=names.map(name=>{const file=path.join(root,name);digests.push(sha(fs.readFileSync(file)));return readJSON(file);});
        const r=post.record,d=pre.decision,a=action.decision,q=pre.information.decision,t=r.task,z=post.resources;
        assert(state.config.mode==='full'&&state.config.objective==='valid-config'&&state.config.forecast==='task-window','declared full file policy implementation');same(state.config.scopes,plan.scopes,'same executable scopes');
        if(!r.observation||r.observation.artifact===null)return unavailable('business result is missing; entire fixed suite remains unidentified',sha(digests.join('|')),plan.id);
        assert(!post.error&&r.observation&&!r.closure&&!r.resultQueries,'complete independently verifiable result');
        same(r.priorDecision,d,'original decision');same(r.decision,a,'actual action receipt');same(r.information.decision,q,'original information receipt');same(action.information,r.information,'query evidence frozen before action');
        same(r,state.records.find((x:any)=>x.task.id===t.id),'durable task evidence');
        assert(t.id===(role==='candidate'?task.candidateTaskId:task.baselineTaskId)&&t.phase==='eval'&&t.windowEnd-t.windowStart===1000&&t.deadlineAt-t.windowEnd===1000,'fixed task and deadline');
        assert(d.at>=registration.at&&d.at<=t.windowStart&&q.at>=d.at&&q.at<=t.windowStart&&a.at>=t.windowEnd&&a.at<=t.deadlineAt&&r.observation.at>=a.at,'preaction registration and chronology');
        assert(d.policyVersion===binding.id&&a.policyVersion===binding.id&&d.context.policyDefinitionHash===binding.definitionHash&&d.context.informationPolicy===binding.information,'actual executed policy definition');
        same(d.candidates,plan.scopes,'original candidate set');same(a.candidates,plan.scopes,'actual candidate set');
        const contextKeys=['metric','predictionTarget','phase','mode','windowStart','windowEnd','deadlineAt','baselineDigests','rawPredictions','conditionalPredictions','expectedNetValue','worldForecastTarget','windowForecast','parameterAt','informationPolicy','policyDefinitionHash','resourceBudget'];
        same(Object.keys(d.context).sort(),contextKeys.sort(),'decision context excludes hidden task labels and aliases');
        same(Object.keys(a.context).sort(),[...contextKeys,'priorDecisionId','informationDecisionId','observedRevision'].sort(),'action context excludes hidden task labels');
        same(Object.keys(q.context).sort(),['parentDecisionId','priorPredictions','predictedGain','quotedCost','unit','assumption','resourceBudget',...(binding.information==='randomized'?['randomization']:[])].sort(),'information context excludes hidden task labels');
        for(const map of [d.predictions,a.predictions,d.context.rawPredictions,d.context.conditionalPredictions,d.context.expectedNetValue,d.context.baselineDigests,d.context.windowForecast.predictions,d.context.windowForecast.samples])same(Object.keys(map).sort(),[...plan.scopes].sort(),'bounded candidate features');
        same(Object.keys(d.context.windowForecast).sort(),['context','horizonMs','at','priorAlpha','priorBeta','maxRecent','predictions','samples'].sort(),'bounded world forecast features');
        same(d.context.resourceBudget,{unit:'work-credit',total:2.6,modelTokens:0,actionAttempts:1,informationAttempts:1},'identical original domain work allowance');
        same(a.context.resourceBudget,d.context.resourceBudget,'unchanged original action budget');same(q.context.resourceBudget,d.context.resourceBudget,'unchanged original query budget');
        assert(d.context.phase==='eval'&&d.context.mode==='full'&&d.context.windowStart===t.windowStart&&d.context.windowEnd===t.windowEnd&&d.context.deadlineAt===t.deadlineAt,'frozen executable task context');
        same(r.baseline,task.initial,'same fixed baseline for both policies');same(r.observation.files,task.final,'same fixed final source for both policies');
        assert(d.context.metric==='valid-config-change.v1'&&d.context.worldForecastTarget==='baseline-change-given-file-task','goal metric and forecast target');
        for(const receipt of [d,a,q]){assert(receipt.behaviorProbabilities&&Object.keys(receipt.behaviorProbabilities).length===receipt.candidates.length,'actual behavior probabilities retained');let sum=0;for(const key of receipt.candidates){const p=receipt.behaviorProbabilities[key];assert(Number.isFinite(p)&&p>=0&&p<=1,'valid behavior probability');sum+=p;}assert(Math.abs(sum-1)<1e-12&&receipt.behaviorProbabilities[receipt.chosenModel]>0,'sampled behavior support');}
        same(q.context.priorPredictions,d.predictions,'own original information prediction inputs');assert(q.context.parentDecisionId===d.id&&a.context.priorDecisionId===d.id&&a.context.informationDecisionId===q.id,'receipt ancestry');
        const best=(ps:Record<string,number>)=>plan.scopes.reduce((a,b)=>ps[b]>ps[a]?b:a),distribution=(ps:Record<string,number>)=>Object.fromEntries(plan.scopes.map(s=>[s,.1/plan.scopes.length+(s===best(ps)?.9:0)]));
        same(d.behaviorProbabilities,distribution(d.predictions),'implemented original action distribution');
        const utility=(ps:Record<string,number>)=>.9*Math.max(...Object.values(ps))+.1*Object.values(ps).reduce((a,b)=>a+b,0)/plan.scopes.length;
        const qp:Record<string,number>={none:utility(d.predictions)},gain:Record<string,number>={none:0};
        for(const s of plan.scopes){const key='inspect:'+s,p=d.predictions[s];qp[key]=p*utility({...d.predictions,[s]:1})+(1-p)*utility({...d.predictions,[s]:0});gain[key]=10.5*(qp[key]-qp.none)-.4;}
        const bestQuery=plan.scopes.map(s=>'inspect:'+s).reduce((a,b)=>gain[b]>gain[a]?b:a);same(q.predictions,qp,'own information forecasts');same(q.context.predictedGain,gain,'original gain forecasts');
        assert(q.policyVersion===`file-information.v1/${binding.information}/${binding.id}`&&q.context.quotedCost===.4,'actual query program and quote');
        let selected=binding.information==='none'||binding.information==='value'&&gain[bestQuery]<=0?'none':bestQuery;
        if(binding.information==='randomized'){const x=q.context.randomization;assert(x&&x.method==='crypto-uniform-48'&&Number.isSafeInteger(x.numerator)&&x.numerator>=0&&x.numerator<2**48,'recorded original randomization');selected=x.numerator<2**47?'none':bestQuery;}
        assert(q.chosenModel===selected,'actual information program selection');same(q.behaviorProbabilities,Object.fromEntries(Object.keys(qp).map(k=>[k,binding.information==='randomized'?(k==='none'||k===bestQuery?.5:0):k===selected?1:0])),'true information selection probability');
        for(const s of plan.scopes){assert(d.predictions[s]>=0&&d.predictions[s]<=1&&a.predictions[s]>=0&&a.predictions[s]<=1,'own frozen probability');assert(d.context.baselineDigests[s]===sha(Buffer.from(task.initial[s],'base64')),'original source digest');same(fs.readFileSync(path.join(root,'input',s+'.txt')),Buffer.from(task.final[s],'base64'),'actual source bytes');}
        const opId='op1.'+sha(JSON.stringify([state.config.tenantId,t.id,'verify-valid-config-v1']));assert(r.operationId===opId,'business operation identity');
        const op=state.operations.records.find((o:any)=>o.id===opId);assert(op&&op.attempts.length===1,'one actual business attempt');
        const artifactFile=path.join(root,'artifacts',opId+'.json');assert(fs.existsSync(artifactFile),'actual artifact');const raw=fs.readFileSync(artifactFile,'utf8');digests.push(sha(raw));assert(raw===r.observation.artifact,'retained actual artifact');
        const artifact=JSON.parse(raw);same(artifact,{version:'valid-config-change.v1',taskId:t.id,decisionId:a.id,operationId:opId,scope:a.chosenModel,digest:sha(Buffer.from(task.final[a.chosenModel],'base64'))},'bound artifact and semantic digest');
        const query=q.chosenModel==='none'?0:1;assert(r.information.attempts===query,'actual paid query count');
        if(query){const o=r.information.observation;assert(o&&o.scope===q.chosenModel.slice(8)&&o.taskId===t.id&&o.decisionId===q.id&&o.operationId===r.information.operationId&&o.at>=t.windowEnd&&o.at<=a.at,'bound query observation');same(o.bytes,task.final[o.scope],'query bytes');assert(o.digest===sha(Buffer.from(o.bytes,'base64'))&&o.qualifies===(task.initial[o.scope]!==task.final[o.scope]&&!!valid(Buffer.from(o.bytes,'base64'))),'query semantic result');same(readJSON(path.join(root,'artifacts',o.operationId+'.json')),o,'actual query artifact');}
        else assert(r.information.observation===undefined,'no invented free query');
        const expectedPred={...d.predictions};if(query)expectedPred[r.information.observation.scope]=r.information.observation.qualifies?1:0;same(a.predictions,expectedPred,'own actual preaction forecasts');
        same(a.behaviorProbabilities,query?distribution(a.predictions):d.behaviorProbabilities,'actual post-information action distribution');
        const goal=task.initial[a.chosenModel]!==task.final[a.chosenModel]&&!!valid(Buffer.from(task.final[a.chosenModel],'base64'))&&r.observation.at<=t.deadlineAt;
        same(z.budget,plan.budget,'same measured budget');
        same(z.phases.map((p:any)=>p.name),['plan','information','action','verify'],'complete measured phases');
        assert(d.at>=z.phases[0].start.calendarAt&&q.at<=z.phases[0].end.calendarAt&&a.at>=z.phases[1].start.calendarAt&&a.at<=z.phases[1].end.calendarAt&&r.observation.at>=z.phases[3].start.calendarAt&&r.observation.at<=z.phases[3].end.calendarAt,'receipt times within actual measured work');
        const cpu=(z.end.cpu.user+z.end.cpu.system-z.start.cpu.user-z.start.cpu.system)/1000,wall=z.end.wall-z.start.wall;
        assert(Number.isFinite(cpu)&&cpu>=0&&Number.isFinite(wall)&&wall>=1000&&Math.abs(cpu-z.cpuMs)<1e-8&&Math.abs(wall-z.elapsedMs)<1e-8,'full task counters');
        let phaseCpu=0,phaseWall=0,previous=z.start;for(const p of z.phases){assert(!p.error&&p.start.wall>=previous.wall&&p.end.wall>=p.start.wall&&p.end.wall<=z.end.wall,'phase chronology');for(const k of ['user','system'])assert(p.start.cpu[k]>=previous.cpu[k]&&p.end.cpu[k]>=p.start.cpu[k]&&p.end.cpu[k]<=z.end.cpu[k],'phase CPU counters');phaseCpu+=(p.end.cpu.user+p.end.cpu.system-p.start.cpu.user-p.start.cpu.system)/1000;phaseWall+=p.end.wall-p.start.wall;previous=p.end;}
        assert(Math.abs(cpu-phaseCpu-z.outsidePhaseCpuMs)<1e-8&&Math.abs(wall-phaseWall-z.outsidePhaseWallMs)<1e-8,'unnamed resources included');
        const cost=.2+.4*query+1+.4+(goal?0:.5)+cpu*.001+wall*.0001;
        budgetVerified&&=cpu<=500&&wall<=3000&&cost<=3.3;totals[role]+=(goal?10:0)-cost;ids.push(d.id,a.id,q.id);start=Math.min(start,d.at);end=Math.max(end,r.observation.at);
      }
    }
    assert(new Set(ids).size===ids.length,'unique original decision identities');
    const difference=totals.candidate-totals.baseline,status=budgetVerified&&difference>plan.minimumNetGain?'accepted':'rejected';
    return {evidenceId:plan.id,phase,status,candidateFingerprint:goalPolicyFingerprint(candidate),baselineFingerprint:goalPolicyFingerprint(baseline),metric:this.metric,scope:'fixed-task-suite',evidenceDigest:sha(digests.join('|')),
      reason:`${plan.classification}; fixed suite difference ${difference}; no population or long-term advantage certificate`,window:{start,end},decisionIds:ids,budgetVerified,
      comparison:{candidate:totals.candidate,baseline:totals.baseline,difference,minimum:plan.minimumNetGain}};
  }
  revalidate(verdict:GoalEvidenceVerdict,candidate:Policy,baseline:Policy):boolean {
    return isDeepStrictEqual(this.evaluate(candidate,baseline,verdict.phase),verdict);
  }
}
