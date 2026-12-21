import {synergyRead,synergyMode,synergyDepth,fitSynergy,synergyForecast,priceSynergy,type SynergyProfile} from './file-evidence-synergy.js';
import {fileActionDistribution,sampleFileAction} from './file-action-sampling.js';
import {streamProfile} from './file-evidence-stream.js';
import {crossProfile,crossValidity,marginalPredictor,marginalForecast,type CrossProfile} from './file-evidence-cross-role.js';
import {jointProfile,jointPredictor,jointForecast,type JointProfile} from './file-evidence-joint-filter.js';
import {createPartitionProfiler,type PartitionProfile} from './file-evidence-partition.js';
import {planGuard,streamReadSupported} from './file-evidence-guard.js';
import {INVESTMENT,SHARED,investmentQuote,sharedQuote} from './file-evidence-investment.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as tariff, acceptsFileConfiguration,
  type FileChangeRecord} from './file-change-contract.js';
import type {FileChangeSkill} from './file-change-skill.js';
import type {CounterfactualDecisionReceipt} from './counterfactual-decision-ledger.js';

export const HORIZON='evidence-horizon.v1';
export const COVERAGE='paired-coverage.v1';
export type FileHorizonTraining=typeof COVERAGE|typeof INVESTMENT|typeof SHARED;
const modes={
  'evidence-synergy.v1':'synergy',
  'evidence-synergy-myopic.v1':'synergyMyopic',
  'evidence-renewal.v1':'adaptive',
  'evidence-renewal-duration.v1':'duration',
  'evidence-renewal-myopic.v1':'myopic',
  'evidence-renewal-frozen.v1':'frozen',
  'evidence-renewal-open.v1':'open',
  'evidence-stream.v1':'stream',
  'evidence-stream-source.v1':'source',
  'evidence-stream-joint.v1':'joint',
  'evidence-reliability.v1':'reliable',
  'evidence-reliability-source.v1':'reliableSource',
  'evidence-reliability-guard.v1':'guard',
  'evidence-joint-action.v1':'jointAction',
  'evidence-joint-action-source.v1':'jointActionSource',
  'evidence-cross-role.v1':'cross',
  'evidence-cross-role-source.v1':'crossSource',
  'evidence-cross-role-local.v1':'crossLocal',
  'evidence-marginal.v1':'marginal',
  'evidence-marginal-source.v1':'marginalSource',
  'evidence-marginal-local.v1':'marginalLocal',
  'evidence-joint-filter.v1':'filter',
  'evidence-joint-filter-source.v1':'filterSource',
  'evidence-joint-filter-local.v1':'filterLocal',
  'evidence-joint-filter-sparse.v1':'filterSparse',
  'evidence-contingent.v1':'contingent',
  'evidence-contingent-source.v1':'contingentSource',
  'evidence-contingent-sparse.v1':'contingentSparse',
  'evidence-contingent-sparse-source.v1':'contingentSparseSource',
  'evidence-partition.v1':'partition',
  'evidence-partition-reserve.v1':'partitionReserve',
  'evidence-partition-source.v1':'partitionSource',
  'evidence-partition-fixed.v1':'partitionFixed',
  'evidence-partition-stable.v1':'partitionStable',
} as const;
export function partitionRead(version?:string){
  return version==='evidence-partition.v1'||version==='evidence-partition-reserve.v1'||version==='evidence-partition-source.v1'||
    version==='evidence-partition-fixed.v1'||version==='evidence-partition-stable.v1';
}
export function contingentRead(version?:string){
  return synergyRead(version)||partitionRead(version)||version==='evidence-contingent.v1'||version==='evidence-contingent-source.v1'||
    version==='evidence-contingent-sparse.v1'||version==='evidence-contingent-sparse-source.v1';
}
export function jointFilter(version?:string){
  return contingentRead(version)||version==='evidence-joint-filter.v1'||version==='evidence-joint-filter-source.v1'||
    version==='evidence-joint-filter-local.v1'||version==='evidence-joint-filter-sparse.v1';
}
export function marginalRole(version?:string){
  return jointFilter(version)||version==='evidence-marginal.v1'||version==='evidence-marginal-source.v1'||version==='evidence-marginal-local.v1';
}
export function crossRole(version?:string){
  return marginalRole(version)||version==='evidence-cross-role.v1'||version==='evidence-cross-role-source.v1'||version==='evidence-cross-role-local.v1';
}
export function jointAction(version?:string){
  return crossRole(version)||version==='evidence-joint-action.v1'||version==='evidence-joint-action-source.v1';
}
export function reliabilityModel(version?:string){
  return jointAction(version)||version==='evidence-reliability.v1'||version==='evidence-reliability-source.v1'||version==='evidence-reliability-guard.v1';
}
export function streams(version?:string){
  return version==='evidence-stream.v1'||version==='evidence-stream-source.v1'||version==='evidence-stream-joint.v1'||reliabilityModel(version);
}
export const renewalVersions=Object.keys(modes) as (keyof typeof modes)[];
export type RenewalVersion=typeof renewalVersions[number];
export function renews(value?:string):value is RenewalVersion{return renewalVersions.some(v=>v===value);}
export function precommits(version?:string){return version==='locked-successor.v1'||version===HORIZON||renews(version);}
type Index<T>=Record<string,T>;
type Label=boolean|null;
interface Duration {mass:number[]; same:number[]}
type Renewal={episode:number;episodes:number;mode:typeof modes[RenewalVersion];belief:Index<number>;unrelated?:Index<number>;duration?:Index<Duration>};
type Components={source:Index<number>;alternate:Index<number>;neutral?:Index<number>};
export function forecastsNextGroup(r?:Renewal){
  return !!r&&(r.mode==='adaptive'||r.mode==='open'||r.mode==='duration')&&r.episode+1<r.episodes;
}
type Experiment={values:Index<number>;preferred:string;greedy:string};
type JointOffer={version:'joint-action-observation.v1';offers:Index<Index<number>>;committed:string};
function bestLaw(scopes:readonly string[],greedy:string,values:Index<number>){
  const other=scopes[Number(greedy===scopes[0])];
  return values[other]-values[greedy]>1e-10?other:greedy;
}
const bit=(word:number,t:number)=>(word>>(3-t))&1;
const all=Array.from({length:16},(_,i)=>i);
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const table=<T>(scopes:readonly string[],get:(s:string,i:number)=>T):Index<T>=>
  Object.fromEntries(scopes.map((s,i)=>[s,get(s,i)]));

/** Four cadence-aligned windows form an episode. Marginalize hidden bits
 * in each partially observed training episode. Pseudocount mass 2, 12
 * fixed MAP-EM iterations. A support count NEVER includes fractional rows. */
export function compileHorizon(scopes:readonly string[],labels:Index<Label[]>){
  const n=labels[scopes[0]]?.length;
  if(scopes.length!==2||new Set(scopes).size!==2||!n||n>32)throw Error('invalid horizon training set');
  return table(scopes,s=>{
    const ys=labels[s];
    if(!Array.isArray(ys)||ys.length!==n||Array.from(ys).some(y=>y!==null&&typeof y!=='boolean'))throw Error('invalid horizon labels');
    const counts=Array.from({length:4},()=>Array.from({length:4},()=>[0,0,0,0]));
    const compatible:number[][]=[];
    for(let start=0;start<n;start+=4){
      const block=ys.slice(start,start+4);
      if(block.every(y=>y===null))continue;
      compatible.push(all.filter(w=>block.every((y,j)=>y===null||Number(y)===bit(w,j))));
      for(let i=0;i<block.length;i++)for(let j=i+1;j<block.length;j++){
        if(block[i]!==null&&block[j]!==null)counts[i][j][2*Number(block[i])+Number(block[j])]++;
      }
    }
    const supported=counts.map(row=>row.map(([a,b,c,d])=>a+b>=2&&c+d>=2));
    let weights=all.map(()=>1/16);
    for(let iteration=0;iteration<12;iteration++){
      const next=all.map(()=>1/8);
      for(const set of compatible){
        const total=sum(set.map(i=>weights[i]));
        for(const i of set)next[i]+=weights[i]/total;
      }
      weights=next.map(x=>x/(2+compatible.length));
    }
    return {weights,counts,supported};
  });
}

type Profile=Index<ReturnType<typeof compileHorizon>[string]&{posterior?:number[];reliability?:number[]}>;
type AnyProfile=SynergyProfile|Profile|CrossProfile|JointProfile|PartitionProfile;
export function horizonValidity(weights:number[],mask:string){
  if(mask.length>3||/[^01?]/.test(mask))throw Error('invalid horizon prefix');
  let yes=0,no=0;
  for(const w of all){
    let matches=true;
    for(let i=0;i<mask.length;i++)if(mask[i]!=='?'&&Number(mask[i])!==bit(w,i)){matches=false;break;}
    if(matches){
      if(bit(w,mask.length))yes+=weights[w];else no+=weights[w];
    }
  }
  if(!Number.isFinite(yes+no)||yes+no<=0)throw Error('unsupported evidence prefix');
  // Keep a symmetric posterior symmetric on the action grid. Small differences
  // from accumulation order must not flip a 95:5 action law.
  return Math.round(1e14*(yes/(yes+no)))/1e14;
}

function supportedForecast(model:Profile[string],mask:string){
  // With a mixture of pair hypotheses an earlier bit can also explain
  // another observed pair, changing the odds of a competing relation.
  if(model.reliability)return horizonValidity(model.weights,mask);
  const usable=Array.from(mask,(value,i)=>model.supported[i][mask.length]?value:'?').join('');
  return horizonValidity(model.weights,usable);
}

// Never inspect a verifier's unacquired per-scope labels. A query is admissible
// only if independent settlement verified the very same changed revision.
function label(r:FileChangeRecord,s:string):Label{
  const o=r.observation;
  if(!r.applied||!o||o.at>r.task.deadlineAt||o.files[s]===r.baseline[s])return null;
  if(r.decision.chosenModel===s&&r.verdict?.conditionalEligible)return r.verdict.goalAchieved;
  const q=r.information?.observation;
  return q?.scope===s&&q.at<=r.task.deadlineAt&&q.bytes===o.files[s]?acceptsFileConfiguration(q.bytes):null;
}

/** Spend the existing action budget on the least covered role. Only completed
 * episodes vote. Recomputing the preference mid-block would itself break pairs. */
export function coveragePreference(scopes:readonly string[],records:readonly FileChangeRecord[]){
  const tick=records.length;
  if(scopes.length!==2||tick>=32)throw Error('paired coverage requires two roles and at most 32 tasks');
  const deficits=table(scopes,s=>{
    const counts=Array(12).fill(0);
    for(let k=0;k+4<=tick;k+=4){
      const block=records.slice(k,k+4).map(row=>label(row,s));
      let pair=0;
      for(let i=0;i<3;i++)for(let j=i+1;j<4;j++,pair++){
        if(block[i]!==null&&block[j]!==null)counts[2*pair+Number(block[i])]++;
      }
    }
    return sum(counts.map(n=>Math.max(0,2-n)));
  });
  const [a,b]=scopes;
  const preferred=deficits[a]+deficits[b]===0?null:deficits[a]>=deficits[b]?a:b;
  return {version:COVERAGE,tick,deficits,preferred};
}

export function trainingPreference(version:FileHorizonTraining,scopes:readonly string[],records:readonly FileChangeRecord[],scores:Index<number>){
  if(version===COVERAGE)return coveragePreference(scopes,records);
  if(version===SHARED)return sharedQuote(scopes,table(scopes,s=>records.map(r=>label(r,s))),scores);
  if(version!==INVESTMENT)throw Error('unknown horizon training');
  return investmentQuote(scopes,table(scopes,s=>records.map(r=>label(r,s))),scores);
}

function trainingLabels(skill:FileChangeSkill){
  // Called only after validateFileChangeSkill has replayed the original ledger.
  const {records,config}=skill.source,scopes=config.scopes;
  if(config.information!=='none'||config.trainingInformation!==undefined||config.informationBudget!==undefined||
    config.actionSampling!=='epsilon-uniform-48.v1'
    ||records.some((r,i)=>r.information?.attempts!==0||r.task.windowStart!==records[0].task.windowStart+i*3000))
    throw Error('horizon needs aligned action-only training');
  return table(scopes,s=>records.map(r=>label(r,s)));
}

export function horizonFromSkill(skill:FileChangeSkill){
  return compileHorizon(skill.source.config.scopes,trainingLabels(skill));
}

// Exclude the entire in-progress group. Its observed labels condition the
// current prediction via masks, without also training the next prior.
export function streamFromSkill(skill:FileChangeSkill,prefix:readonly FileChangeRecord[],version?:string,
  filter:typeof jointProfile=jointProfile,partition?:ReturnType<typeof createPartitionProfiler>):AnyProfile{
  const source=trainingLabels(skill);
  const finished=prefix.slice(0,prefix.length-prefix.length%3);
  if(crossRole(version)){
    const scopes=skill.source.config.scopes;
    const masks=table(scopes,s=>Array.from({length:finished.length/3},(_,i)=>
      finished.slice(i*3,i*3+3).map(r=>label(r,s)).map(bit=>bit===null?'?':String(+bit)).join('')));
    if(synergyRead(version))return fitSynergy(scopes,masks);
    if(partitionRead(version))return (partition??createPartitionProfiler())(scopes,source,masks,
      version==='evidence-partition-fixed.v1'?'fixed':version==='evidence-partition-stable.v1'?'stable':'adaptive');
    if(jointFilter(version))return filter(scopes,source,masks,version==='evidence-joint-filter-local.v1'?'local':
      version==='evidence-joint-filter-sparse.v1'||version==='evidence-contingent-sparse.v1'||
        version==='evidence-contingent-sparse-source.v1'?'sparse':'full');
    return crossProfile(scopes,source,masks,version==='evidence-cross-role-local.v1'||version==='evidence-marginal-local.v1');
  }
  return table(skill.source.config.scopes,s=>{
    const profile=streamProfile(source[s],finished.map(r=>label(r,s)),reliabilityModel(version)?'reliability':'stream');
    // Hold reliability fixed while using the same joint conditioning rule.
    return version==='evidence-stream-joint.v1'?{...profile,reliability:[1]}:profile;
  });
}

export function horizonState(scopes:readonly string[],profile:AnyProfile,prefix:readonly FileChangeRecord[]):HorizonState{
  const tick=prefix.length;
  const masks=table(scopes,s=>prefix.map(r=>{
    const y=label(r,s);
    return y===null?'?':String(Number(y));
  }).join(''));
  return {version:HORIZON,tick,masks,profile};
}

export interface HorizonState {
  version:typeof HORIZON|RenewalVersion; tick:number; masks:Index<string>; profile:AnyProfile;
  renewal?:Renewal&Components&{reads:number;both?:number}; experiment?:Experiment;
}
const rounded=(x:number)=>Math.round(x*1e14)/1e14;
function components(model:Profile[string],mask:string){
  const source=supportedForecast(model,mask);
  const alternate=mask.length===2&&mask[0]!=='?'&&(model.supported[0][2]||model.reliability)
    ?supportedForecast(model,(mask[0]==='1'?'0':'1')+mask[1]):source;
  const neutral=mask.length===2?supportedForecast(model,'?'+mask[1]):source;
  return {source,alternate,neutral};
}
function mixed(p:number,source:number,alternate:number,u=0,neutral=source){
  return source===alternate?source:rounded(p*source+(1-p-u)*alternate+u*neutral);
}

// The likelihoods come from the pre-action receipt. An unobserved,
// unchanged, late or unbound revision supplies no likelihood ratio.
export function renewBelief(p:number,source:number,alternate:number,outcome:Label){
  let posterior=p;
  if(outcome!==null&&source!==alternate){
    const a=p*(outcome?source:1-source),b=(1-p)*(outcome?alternate:1-alternate);
    posterior=a/(a+b);
  }
  return rounded(.05+.9*posterior);
}

// One unknown, time-invariant switch rate per role. Preserve correlation
// between the rate and the current regime, including through missing labels.
const hazards=[.01,.05,.25] as const;
const initialDuration=():Duration=>({mass:hazards.map(()=>1/3),same:hazards.map(()=>.9)});
export function durationBelief(d:Duration){
  return rounded(sum(d.mass.map((w,i)=>w*d.same[i])));
}
function validDuration(d:Duration|undefined,p:number){
  const valid=(a:number[])=>Array.isArray(a)&&a.length===hazards.length&&
    hazards.every((_,i)=>Number.isFinite(a[i])&&a[i]>=0&&a[i]<=1);
  return d&&valid(d.mass)&&valid(d.same)&&Math.abs(sum(d.mass)-1)<1e-12&&durationBelief(d)===p;
}
export function renewDuration(d:Duration,q:number,r:number,outcome:Label):Duration{
  const informative=outcome!==null&&q!==r;
  const likelihood=(v:number)=>!informative?1:outcome?v:1-v;
  const a=d.same.map(p=>p*likelihood(q));
  const evidence=d.same.map((p,i)=>a[i]+(1-p)*likelihood(r));
  const weights=d.mass.map((w,i)=>w*evidence[i]);
  const total=sum(weights);
  if(!(total>0)||evidence.some(v=>!(v>0)))throw Error('impossible evidence duration');
  const mass=informative?weights.map(w=>rounded(w/total)):d.mass.slice();
  if(informative)mass[2]=rounded(1-mass[0]-mass[1]);
  const same=hazards.map((h,i)=>rounded(h+(1-2*h)*(informative?a[i]/evidence[i]:d.same[i])));
  return {mass,same};
}

// A third explanation removes only the first bit. Other supported evidence
// and the change forecast remain intact. Transition mass is .025 per other state.
export function renewOpen(p:number,u:number,q:number,r:number,n:number,outcome:Label):[number,number]{
  if(outcome!==null&&q!==r){
    const likelihood=(v:number)=>outcome?v:1-v;
    const same=p*likelihood(q),opposite=(1-p-u)*likelihood(r),unrelated=u*likelihood(n);
    const total=same+opposite+unrelated;
    if(!(total>0))throw Error('impossible evidence renewal');
    p=same/total;
    u=unrelated/total;
  }
  return [rounded(.025+.925*p),rounded(.025+.925*u)];
}

export function renewalState(scopes:readonly string[],profile:AnyProfile,prefix:readonly FileChangeRecord[],
  version:RenewalVersion,episodes:number):HorizonState{
  const episode=Math.floor(prefix.length/3);
  if(episode>=episodes)throw Error('evidence episodes exhausted');
  const group=prefix.slice(episode*3);
  const state=horizonState(scopes,profile,group);
  const mode=modes[version];
  const previous=prefix[episode*3-1];
  const saved=(previous?.priorDecision?.context.horizon as HorizonState|undefined)?.renewal;
  if(episode&&(!saved||saved.episode!==episode-1||saved.mode!==mode))throw Error('missing verified renewal history');
  const open=mode==='open'?table(scopes,s=>saved?renewOpen(saved.belief[s],saved.unrelated![s],saved.source[s],
    saved.alternate[s],saved.neutral![s],label(previous,s)):[.75,.15]):undefined;
  const duration=mode==='duration'?table(scopes,s=>saved?renewDuration(saved.duration![s],
    saved.source[s],saved.alternate[s],label(previous,s)):initialDuration()):undefined;
  const belief=table(scopes,s=>{
    if(duration)return durationBelief(duration[s]);
    if(open)return open[s][0];
    if(mode==='frozen'||streams(version))return 1;
    return saved?renewBelief(saved.belief[s],saved.source[s],saved.alternate[s],label(previous,s)):.9;
  });
  const reads=1-sum(group.map(r=>r.information?.attempts??0));
  if(reads<0)throw Error('episode inspection budget exceeded');
  if(crossRole(version)){
    const joint=synergyRead(version)?synergyForecast(scopes,profile as SynergyProfile,state.masks):jointFilter(version)?jointForecast(scopes,profile as JointProfile|PartitionProfile,state.masks):
      marginalRole(version)?marginalForecast(scopes,profile as CrossProfile,state.masks):undefined;
    const source=joint?.validity??crossValidity(scopes,profile as CrossProfile,state.masks);
    return {...state,version,renewal:{episode,episodes,mode,belief,reads,source,alternate:{...source},...(joint?{both:joint.both}:{})}};
  }
  const terms=table(scopes,s=>components((profile as Profile)[s],state.masks[s]));
  return {...state,version,renewal:{episode,episodes,mode,belief,reads,
    ...(duration?{duration}:{}),
    ...(open?{unrelated:table(scopes,s=>open[s][1]),neutral:table(scopes,s=>terms[s].neutral)}:{}),
    source:table(scopes,s=>terms[s].source),alternate:table(scopes,s=>terms[s].alternate)}};
}

export function validityForecast(scopes:readonly string[],state:HorizonState){
  const r=state.renewal;
  if(r)return table(scopes,s=>mixed(r.belief[s],r.source[s],r.alternate[s],r.unrelated?.[s],r.neutral?.[s]));
  return table(scopes,s=>supportedForecast((state.profile as Profile)[s],state.masks[s]));
}

const net=(p:number)=>tariff.benefit*p-tariff.reasoning-1000*tariff.waitPerMs-tariff.action-tariff.verification-tariff.failedGoal*(1-p);
interface Inputs {
  scopes:readonly string[]; profile:AnyProfile; masks:Index<string>; changes:Index<boolean[]>;
  tick:number; remaining:number; reads:number; renewal?:Renewal; disableReads?:boolean; draw?:number;
}

/** The action law never sees the realized draw. For contingent inspection
 * we price both branches first, then select one using the locked draw.
 * No descendant node knows the actual draw at any other step. */
export function planHorizon({scopes,profile,masks,changes,tick,remaining,reads,renewal,disableReads,draw}:Inputs){
  const reserve=renewal?.mode==='partitionReserve';
  const partition=reserve||renewal?.mode==='partition'||renewal?.mode==='partitionSource'||
    renewal?.mode==='partitionFixed'||renewal?.mode==='partitionStable';
  const contingent=synergyMode(renewal?.mode)||partition||renewal?.mode==='contingent'||renewal?.mode==='contingentSource'||
    renewal?.mode==='contingentSparse'||renewal?.mode==='contingentSparseSource';
  const filter=contingent||renewal?.mode==='filter'||renewal?.mode==='filterSource'||renewal?.mode==='filterLocal'||renewal?.mode==='filterSparse';
  const marginal=filter||renewal?.mode==='marginal'||renewal?.mode==='marginalSource'||renewal?.mode==='marginalLocal';
  const paired=marginal||renewal?.mode==='cross'||renewal?.mode==='crossSource'||renewal?.mode==='crossLocal';
  const joint=paired||renewal?.mode==='jointAction'||renewal?.mode==='jointActionSource';
  if(![0,1].includes(reads)||!Number.isInteger(remaining)||remaining<1||!Number.isInteger(tick)||tick<0||tick+remaining>4||
    scopes.length!==2||scopes.some(s=>masks[s].length!==tick||changes[s].length>32))throw Error('invalid evidence horizon');
  if(renewal&&(tick+remaining!==3||!Number.isInteger(renewal.episodes)||renewal.episodes>42||
    !Number.isInteger(renewal.episode)||renewal.episode<0||renewal.episode>=renewal.episodes||
    !Object.values(modes).includes(renewal.mode)||scopes.some(s=>{
      const b=renewal.belief[s],u=renewal.unrelated?.[s];
      return !Number.isFinite(b)||b<0||b>1||(joint||['frozen','stream','source','joint','reliable','reliableSource','guard'].includes(renewal.mode))&&b!==1||
        (renewal.mode==='duration'?!validDuration(renewal.duration?.[s],b):renewal.duration!==undefined)||
        (renewal.mode==='open'?u===undefined||!Number.isFinite(u)||u<0||u+b>1:u!==undefined);
    })))throw Error('invalid renewal horizon');
  if(renewal&&synergyMode(renewal.mode))return priceSynergy({scopes,profile:profile as SynergyProfile,masks,changes,tick,reads,renewal,disableReads,draw});
  if(renewal?.mode==='guard'){
    return {...planGuard({scopes,profile:profile as Profile,masks,changes,tick,reads},horizonValidity),experiment:undefined};
  }
  const crosses=forecastsNextGroup(renewal);
  const laws=scopes.map(s=>fileActionDistribution(scopes,s).probabilities);
  const cache=new Map<string,number>();
  const forecasts=new Map<string,ReturnType<typeof components>>();
  const crossForecasts=new Map<string,Index<number>>();
  if(filter&&partition!==((profile as JointProfile|PartitionProfile).version==='signed-partition.v1'))
    throw Error('posterior does not match evidence policy');
  const infer=filter?jointPredictor(scopes,profile as JointProfile|PartitionProfile):
    marginal?marginalPredictor(scopes,profile as CrossProfile):undefined;
  const jointMass=new Map<string,number[]>();
  const root:Index<number>={};
  const offers:JointOffer['offers']={};
  type Branches=Index<Index<number>>;
  let first:Branches|undefined,blind:Branches|undefined;
  function inspect(branch:Index<number>){
    return Object.keys(branch).find(k=>branch[k]-branch.none>1e-10)??'none';
  }
  function resolve(branches:Branches,greedy:string,record:boolean){
    const values=table(scopes,(_,j)=>sum(scopes.map(s=>laws[j][s]*branches[s][inspect(branches[s])])));
    const preferred=bestLaw(scopes,greedy,values);
    if(record){
      first=branches;
      experiment={greedy,preferred,values};
    }else blind=branches;
    return values[preferred];
  }
  let rootGreedy='';
  let experiment:Experiment|undefined;
  // A suffix never evicts a simulated observation in six steps. Two histories
  // at the same depth with equal counts therefore have identical transitions.
  const rates=scopes.map(s=>Array.from({length:remaining+(crosses?3:0)},(_,d)=>{
    const base=changes[s].slice(d-32);
    return Array.from({length:d+1},(_,k)=>(1+base.filter(Boolean).length+k)/(2+base.length+d));
  }));
  function visit(prefix:string[],added:number[],budget:number,belief:number[],unrelated:number[],depth:number,futureGrant:number,record?:Index<number>):number{
    const t=prefix[0].length;
    const key=[depth,...prefix,...added,budget,...belief,...unrelated,futureGrant].join('/');
    const old=cache.get(key);
    if(old!==undefined&&!record)return old;
    const context=prefix.join('/');
    if(paired&&!crossForecasts.has(context)){
      const observed=table(scopes,(_,i)=>prefix[i]);
      if(infer){
        const {validity,both}=infer(observed);
        const [a,b]=scopes.map(s=>validity[s]);
        jointMass.set(context,[1-a-b+both,b-both,a-both,both]);
        crossForecasts.set(context,validity);
      }else crossForecasts.set(context,crossValidity(scopes,profile as CrossProfile,observed));
    }
    const predictions=scopes.map((s,i)=>{
      if(paired){
        const v=crossForecasts.get(context)![s];
        return {source:v,alternate:v,neutral:v};
      }
      const slot=i+prefix[i];
      if(!forecasts.has(slot))forecasts.set(slot,components((profile as Profile)[s],prefix[i]));
      return forecasts.get(slot)!;
    });
    const p=predictions.map(({source,alternate,neutral},i)=>renewal?mixed(belief[i],source,alternate,unrelated[i],neutral):source);
    const c=added.map((n,i)=>rates[i][depth][n]);
    const values=p.map((v,i)=>net(c[i]*v));
    const greedy=Number(values[1]>values[0]),law=laws[greedy];
    if(record&&joint)rootGreedy=scopes[greedy];
    const immediate=sum(scopes.map((s,i)=>law[s]*values[i]));
    if(depth+1===rates[0].length){
      if(contingent&&depth===0){
        const value=resolve(table(scopes,(_,i)=>({none:values[i]})),scopes[greedy],!!record);
        cache.set(key,value);
        return value;
      }
      if(record)record.none=immediate;
      if(record&&joint)offers.none=table(scopes,(_,j)=>sum(scopes.map((s,i)=>laws[j][s]*values[i])));
      cache.set(key,immediate);
      return immediate;
    }
    const boundary=crosses&&t===2;
    const branches=contingent?table<Index<number>>(scopes,()=>({})):undefined;
    let best=-Infinity;
    for(const read of [-1,0,1]){
      if(read!==-1){
        const model=(profile as Profile)[scopes[read]];
        if(!budget||!paired&&!(model.reliability?streamReadSupported(model.supported,prefix[read])
          :model.supported[t].slice(t+1,tick+remaining).some(Boolean)))continue;
      }
      let value=immediate-(read===-1?0:FILE_INFORMATION_COST);
      const conditional=[...values];
      for(const action of [0,1]){
        if(branches&&action===read)continue;
        // Describe a role by (changed, observed suffix, mass), then take
        // the product. Unchanged and unobserved revisions are distinct.
        const outcomes=scopes.map((s,i)=>{
          const rows:[boolean,string,number][]=[[false,'?',1-c[i]]];
          if(i===read||i===action)rows.push([true,'0',c[i]*(1-p[i])],[true,'1',c[i]*p[i]]);
          else rows.push([true,'?',c[i]]);
          return rows;
        });
        for(const [x,a,pa] of outcomes[0])for(const [y,b,pb] of outcomes[1]){
          const counts=[added[0]+Number(x),added[1]+Number(y)];
          if(boundary){
            const updatedNoise:number[]=[];
            const updated=predictions.map(({source,alternate,neutral},i)=>{
              const label=i?b:a;
              const outcome=label==='?'?null:label==='1';
              // There is only one group boundary in the rolling horizon.
              // The next group's marginal is sufficient for its terminal payoffs.
              if(renewal?.mode==='duration')return durationBelief(renewDuration(renewal.duration![scopes[i]],source,alternate,outcome));
              if(renewal?.mode!=='open')return renewBelief(belief[i],source,alternate,outcome);
              const [p,u]=renewOpen(belief[i],unrelated[i],source,alternate,neutral,outcome);
              updatedNoise.push(u);
              return p;
            });
            conditional[action]+=pa*pb*visit(['',''],counts,futureGrant,updated,updatedNoise,depth+1,0);
          }else if(joint){
            // If both outcomes are visible, a common hidden predecessor
            // can correlate them. With one visible bit its marginal suffices.
            const mass=marginal&&a!=='?'&&b!=='?'
              ?c[0]*c[1]*jointMass.get(context)![2*Number(a)+Number(b)]:pa*pb;
            let continuation=visit([prefix[0]+a,prefix[1]+b],counts,read===-1?budget:0,belief,unrelated,depth+1,0);
            if(reserve&&read!==-1){
              // Price an uninformative inspection separately from waiting:
              // keep the ordinary result and change flags, lose the grant.
              // The fee is charged once in both cases, outside this sum.
              const missed=[prefix[0]+(read===0?'?':a),prefix[1]+(read===1?'?':b)];
              const dropout=visit(missed,counts,0,belief,unrelated,depth+1,0);
              continuation=(continuation+dropout)/2;
            }
            conditional[action]+=mass*continuation;
          }else{
            const w=law[scopes[action]]*pa*pb;
            if(w>0)value+=w*visit([prefix[0]+a,prefix[1]+b],counts,read===-1?budget:0,belief,unrelated,depth+1,futureGrant);
          }
        }
      }
      if(boundary){
        // One action was already budgeted. Its verified outcome can distinguish
        // the two hypotheses before a new read becomes available.
        const offers=laws.map(distribution=>sum(scopes.map((s,i)=>distribution[s]*conditional[i])));
        const preferred=futureGrant&&offers[1-greedy]-offers[greedy]>1e-10?1-greedy:greedy;
        if(record&&futureGrant)experiment={values:table(scopes,(_,i)=>offers[i]),preferred:scopes[preferred],greedy:scopes[greedy]};
        value=offers[preferred];
      }
      const keyForRead=read===-1?'none':'inspect:'+scopes[read];
      if(branches){
        for(const [i,s] of scopes.entries())if(i!==read)
          branches[s][keyForRead]=conditional[i]-(read<0?0:FILE_INFORMATION_COST);
        continue;
      }
      if(joint){
        // The cost of choosing the less attractive role today is included.
        // Optimize the two legal distributions before drawing any action.
        const alternatives=table(scopes,(_,j)=>sum(scopes.map((s,i)=>laws[j][s]*conditional[i]))-
          (read<0?0:FILE_INFORMATION_COST));
        value=alternatives[bestLaw(scopes,scopes[greedy],alternatives)];
        if(record)offers[keyForRead]=alternatives;
      }
      if(record)record[keyForRead]=value;
      best=Math.max(best,value);
    }
    if(branches){
      if(depth===0)best=resolve(branches,scopes[greedy],!!record);
      else{
        const values=table(scopes,(_,j)=>sum(scopes.map(s=>laws[j][s]*branches[s][inspect(branches[s])])));
        best=values[bestLaw(scopes,scopes[greedy],values)];
      }
    }
    cache.set(key,best);
    return best;
  }
  const prefix=scopes.map(s=>masks[s]),belief=scopes.map(s=>renewal?.belief[s]??1);
  const unrelated=renewal?.unrelated?scopes.map(s=>renewal.unrelated![s]):[];
  const best=visit(prefix,[0,0],joint&&disableReads?0:reads,belief,unrelated,0,Number(crosses),root);
  const never=visit(prefix,[0,0],0,belief,unrelated,0,0);
  if(contingent){
    // Before the action is sampled the caller requests only the experiment.
    // The query receipt always supplies the original locked action draw.
    const action=sampleFileAction(scopes,experiment!.preferred,draw??0).chosen;
    const returns=first![action];
    return {returns,selected:inspect(returns),never,experiment:experiment!,
      contingent:{version:'action-conditioned-read.v1' as const,action,branches:first!,expected:best,
        neverGivenAction:(blind??first!)[action].none}};
  }
  const selected=Object.keys(root).find(k=>best-root[k]<=1e-10)!;
  if(joint){
    const values=offers[selected];
    const decision:JointOffer={version:'joint-action-observation.v1',offers,committed:selected};
    experiment={greedy:rootGreedy,preferred:bestLaw(scopes,rootGreedy,values),values};
    return {returns:root,selected,never,experiment,joint:decision};
  }
  return {returns:root,selected,never,experiment};
}

export function horizonChoice(prior:CounterfactualDecisionReceipt,changes:Index<boolean[]>,reads:number,policy:string){
  const state=prior.context.horizon as HorizonState,scopes=prior.candidates!;
  const total=prior.context.remainingTasks as number,r=state.renewal;
  const remaining=r?3-state.tick:total;
  if(r)reads=r.reads;
  const draw=contingentRead(state.version)?(prior.context.lockedActionDraw as {numerator:number}).numerator:undefined;
  const offer=planHorizon({...state,scopes,changes,remaining,reads,disableReads:policy==='none',draw});
  const {returns,selected:optimal,never}=offer;
  const keys=Object.keys(returns);
  const selected=policy==='none'?'none':optimal;
  const immediate=sum(scopes.map(s=>prior.predictions[s]!*prior.behaviorProbabilities![s]));
  const joint='joint' in offer?offer.joint:undefined;
  const branch='contingent' in offer?offer.contingent:undefined;
  const predictions=table(keys,k=>{
    if(branch)return prior.predictions[branch.action]!;
    if(!joint)return immediate;
    const preferred=bestLaw(scopes,offer.experiment!.greedy,joint.offers[k]);
    const law=fileActionDistribution(scopes,preferred).probabilities;
    return sum(scopes.map(s=>prior.predictions[s]!*law[s]));
  });
  return {selected,predictions,probabilities:table(keys,k=>Number(k===selected)),
    predictedGain:table(keys,k=>returns[k]-returns.none),plan:{version:state.version,returns,never,
      ...('guard' in offer?{guard:offer.guard}:{}),
      ...(joint?{joint}:{}),
      ...(branch?{contingent:branch}:{}),
      horizon:r&&synergyMode(r.mode)?3*synergyDepth(r)-state.tick:remaining+(forecastsNextGroup(r)?3:0),remainingReads:reads,remainingTasks:total,currentActionGain:0,
      optionValue:returns.none-(branch?.neverGivenAction??never),policyReturn:policy==='none'&&!branch?never:returns[selected],optimal,verifiedReturn:false}};
}
