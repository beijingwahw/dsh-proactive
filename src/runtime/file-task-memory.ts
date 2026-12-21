import {isDeepStrictEqual as equal} from 'node:util';
import {FILE_TASK_DISCOUNTS} from './file-task-discounts.js';
import {initialCoupled,projectCoupled,coupledBranch,coupledMarginal} from './file-coupled-belief.js';

export interface FileTaskMemoryConfig {version:'discounted-task-evidence.v1'|'switching-task-evidence.v1'|'tracking-task-evidence.v1'|'pooled-task-evidence.v1'|'coupled-task-evidence.v1';halfLifeTasks:number}
interface Counts {successes:number;failures:number}
type Mass = [number,number,number,number,number,number];
export type FileTaskMemorySnapshot = {
  tick:number; taskAt:number|null; halfLifeTasks:number; observed:Record<string,boolean>;
} & (
  {version:'discounted-task-evidence.v1'|'pooled-task-evidence.v1'; arms:Record<string,Counts>} |
  {version:'tracking-task-evidence.v1'; arms:Record<string,TrackingArm>} |
  {version:'coupled-task-evidence.v1'; scopes:string[]; mass:number[]} |
  {version:'switching-task-evidence.v1'; arms:Record<string,Mass>}
);

// Joint state (mode, label). Each adjacent pair holds invalid, valid mass.
// The mode persists with the configured discount, otherwise it is redrawn
// uniformly. An unobserved window marginalizes its label by prediction alone.
const repeat = [63/64, 1/64, 1/2] as const;
function uniform(): Mass { return [1/6,1/6,1/6,1/6,1/6,1/6]; }
function probability(mass: Mass) { return mass[1] + mass[3] + mass[5]; }
function project(mass: Mass, discount: number): Mass {
  const next: Mass = [0,0,0,0,0,0];
  const valid = probability(mass), invalid = mass[0] + mass[2] + mass[4];
  for (const [mode, same] of repeat.entries()) {
    const i = mode * 2;
    const no = mass[i] * discount + invalid * (1 - discount) / 3;
    const yes = mass[i+1] * discount + valid * (1 - discount) / 3;
    next[i] = no * same + yes * (1 - same);
    next[i+1] = yes * same + no * (1 - same);
  }
  return next;
}
function condition(mass: Mass, label: boolean): Mass {
  const selected = mass.map((p,i) => i % 2 === Number(label) ? p : 0);
  const evidence = selected.reduce((s,p) => s+p,0);
  if (!(evidence > 0)) throw Error('impossible verified task label');
  return selected.map(p => p / evidence) as Mass;
}

// Internal read-only transition kernel shared by the learner and the finite
// rollout. Unknown labels are marginalized, never converted to misses.
export const switchingBelief = {project, condition, probability} as const;
export type FileSwitchingMass = Mass;

/** The two predictors consume identical, verified labels. The pooled
 * weight is a posterior probability, not an action propensity. Projecting
 * a missing label advances the latent models but adds no likelihood. */
export interface TrackingArm extends Counts {mass:Mass;weight:number}
function pooled(a:Counts){return (1+a.successes)/(2+a.successes+a.failures);}
function trackProbability(a:TrackingArm){
  return a.weight*pooled(a)+(1-a.weight)*probability(a.mass);
}
function trackProject(a:TrackingArm,keep:number):TrackingArm {
  return {...a,mass:project(a.mass,keep),weight:a.weight*keep+(1-keep)*.5};
}
function trackCondition(a:TrackingArm,valid:boolean):TrackingArm {
  // Compute both likelihoods BEFORE either predictor sees this outcome.
  const stable=pooled(a),dynamic=probability(a.mass);
  const x=a.weight*(valid?stable:1-stable),y=(1-a.weight)*(valid?dynamic:1-dynamic);
  if(!(x+y>0))throw Error('impossible tracking evidence');
  return {successes:a.successes+Number(valid),failures:a.failures+Number(!valid),
    weight:x/(x+y),mass:condition(a.mass,valid)};
}
export const trackingBelief={probability:trackProbability,project:trackProject,condition:trackCondition} as const;

/** One admitted task advances every arm. Only acquired, eligible labels
 * condition the switching model or add discounted Beta(1,1) evidence.
 * PlasticityLoop still owns calibration, costs and audit history. */
export class FileTaskMemory {
  readonly config:Readonly<FileTaskMemoryConfig>;
  private value:FileTaskMemorySnapshot;
  constructor(private readonly scopes:readonly string[],config:FileTaskMemoryConfig){
    if(!config||!equal(Object.keys(config).sort(),['halfLifeTasks','version'])||!['discounted-task-evidence.v1','switching-task-evidence.v1','tracking-task-evidence.v1','pooled-task-evidence.v1','coupled-task-evidence.v1'].includes(config.version)
      ||config.version==='coupled-task-evidence.v1'&&(scopes.length!==2||new Set(scopes).size!==2)
      ||!Number.isSafeInteger(config.halfLifeTasks)||config.halfLifeTasks<1||config.halfLifeTasks>128)throw new Error('invalid task-memory contract');
    this.config=Object.freeze({...config});
    const initial = {halfLifeTasks:config.halfLifeTasks, tick:0, taskAt:null, observed:{}};
    this.value = config.version === 'coupled-task-evidence.v1'
      ? {...initial,version:config.version,scopes:[...scopes],mass:initialCoupled()}
      : config.version === 'tracking-task-evidence.v1'
      ? {...initial,version:config.version,arms:Object.fromEntries(scopes.map(s=>[s,{mass:uniform(),weight:.5,successes:0,failures:0}]))}
      : config.version === 'switching-task-evidence.v1'
      ? {...initial, version:config.version, arms:Object.fromEntries(scopes.map(s=>[s,uniform()]))}
      : {...initial, version:config.version, arms:Object.fromEntries(scopes.map(s=>[s,{successes:0,failures:0}]))};
  }
  advance(at:number){
    if(!Number.isSafeInteger(at)||at<0||this.value.taskAt!==null&&at<=this.value.taskAt||!Number.isSafeInteger(this.value.tick+1))throw new Error('task-memory clock must advance once per task');
    const discount=FILE_TASK_DISCOUNTS[this.config.halfLifeTasks-1];
    if(this.value.version==='coupled-task-evidence.v1'){
      if(this.value.tick>0)this.value.mass=projectCoupled(this.value.mass,discount);
    } else if (this.value.version === 'switching-task-evidence.v1') {
      for (const s of this.scopes) this.value.arms[s] = project(this.value.arms[s], discount);
    } else if(this.value.version==='tracking-task-evidence.v1'){
      for(const s of this.scopes)this.value.arms[s]=trackProject(this.value.arms[s],discount);
    } else if(this.value.version==='discounted-task-evidence.v1'){
      for (const arm of Object.values(this.value.arms)) {arm.successes*=discount;arm.failures*=discount;}
    }
    this.value.tick++;this.value.taskAt=at;this.value.observed={};
  }
  observe(scope:string,success:boolean,taskAt:number){
    if(!this.scopes.includes(scope)||typeof success!=='boolean'||this.value.taskAt!==taskAt)throw new Error('label outside prepared task-memory clock');
    if(Object.hasOwn(this.value.observed,scope)){
      if(this.value.observed[scope]!==success)throw new Error('conflicting task-memory label');
      return;
    }
    if(this.value.version==='coupled-task-evidence.v1'){
      const mask=2>>this.scopes.indexOf(scope);
      const branch=coupledBranch(this.value.mass,mask,success?mask:0);
      if(!branch)throw Error('impossible coupled task label');
      this.value.mass=branch.mass;
    } else if (this.value.version === 'switching-task-evidence.v1') {
      this.value.arms[scope] = condition(this.value.arms[scope], success);
    } else if(this.value.version==='tracking-task-evidence.v1'){
      this.value.arms[scope]=trackCondition(this.value.arms[scope],success);
    } else {
      this.value.arms[scope][success?'successes':'failures']++;
    }
    this.value.observed[scope]=success;
  }
  predict(scope:string, frozen=false) {
    if (!this.scopes.includes(scope)) throw new Error('unknown task-memory scope');
    if(this.value.version==='coupled-task-evidence.v1'){
      const mass=frozen&&this.value.tick>0?projectCoupled(this.value.mass,FILE_TASK_DISCOUNTS[this.config.halfLifeTasks-1]):this.value.mass;
      return coupledMarginal(mass,this.scopes.indexOf(scope));
    }
    if (this.value.version === 'switching-task-evidence.v1') {
      const mass = this.value.arms[scope];
      return probability(frozen ? project(mass, FILE_TASK_DISCOUNTS[this.config.halfLifeTasks-1]) : mass);
    }
    if(this.value.version==='tracking-task-evidence.v1'){
      const a = this.value.arms[scope];
      return trackProbability(frozen?trackProject(a,FILE_TASK_DISCOUNTS[this.config.halfLifeTasks-1]):a);
    }
    const a = this.value.arms[scope];
    return (1+a.successes)/(2+a.successes+a.failures);
  }
  snapshot(){return structuredClone(this.value);}
  restore(s:FileTaskMemorySnapshot){
    if(!s||s.version!==this.config.version||s.halfLifeTasks!==this.config.halfLifeTasks
      ||!Number.isSafeInteger(s.tick)||s.tick<0||s.tick===0&&s.taskAt!==null||s.tick>0&&(!Number.isSafeInteger(s.taskAt)||s.taskAt!<0)
      ||!s.observed||Array.isArray(s.observed)||Object.keys(s.observed).some(k=>!this.scopes.includes(k)||typeof s.observed[k]!=='boolean'))throw new Error('invalid task-memory checkpoint');
    if(s.version==='coupled-task-evidence.v1'){
      if(!equal(Object.keys(s).sort(),['halfLifeTasks','mass','observed','scopes','taskAt','tick','version'])
        ||!equal(s.scopes,this.scopes)||!Array.isArray(s.mass)||s.mass.length!==12
        ||Array.from(s.mass).some(p=>!Number.isFinite(p)||p<0||p>1)
        ||Math.abs(s.mass.reduce((a,b)=>a+b,0)-1)>1e-12
        ||s.tick===0&&(!equal(s.mass,initialCoupled())||Object.keys(s.observed).length)
        ||s.scopes.some((scope,i)=>Object.hasOwn(s.observed,scope)&&s.mass.some((p,j)=>p>0&&Boolean(j&(2>>i))!==s.observed[scope])))
        throw Error('invalid coupled task evidence');
      this.value=structuredClone(s);
      return;
    }
    if(!equal(Object.keys(s).sort(),['arms','halfLifeTasks','observed','taskAt','tick','version'])||!s.arms||!equal(Object.keys(s.arms),this.scopes))throw Error('invalid task-memory checkpoint');
    const hasLabel=(scope:string)=>Object.hasOwn(s.observed,scope);
    if(s.version==='tracking-task-evidence.v1'||s.version==='pooled-task-evidence.v1'){
      for(const [scope,a] of Object.entries(s.arms)){
        const keys=s.version==='tracking-task-evidence.v1'?['failures','mass','successes','weight']:['failures','successes'];
        if(!a||!equal(Object.keys(a).sort(),keys)||![a.successes,a.failures].every(x=>Number.isSafeInteger(x)&&x>=0)
          ||a.successes+a.failures>s.tick||hasLabel(scope)&&a[s.observed[scope]?'successes':'failures']<1)
          throw Error('invalid pooled label counts');
        if(s.version==='tracking-task-evidence.v1'){
          const w=s.arms[scope].weight;
          if(!Number.isFinite(w)||w<0||w>1||a.successes+a.failures===0&&w!==.5)
            throw Error('invalid tracking weight');
        }
      }
    }
    if (s.version === 'switching-task-evidence.v1'||s.version==='tracking-task-evidence.v1') {
      for (const scope of this.scopes) {
        const mass=s.version==='tracking-task-evidence.v1'?s.arms[scope].mass:s.arms[scope];
        if (!Array.isArray(mass) || mass.length !== 6 || mass.some(p => !Number.isFinite(p) || p < 0 || p > 1)
            || Math.abs(mass.reduce((sum,p) => sum+p,0)-1) > 1e-12
            || (s.tick === 0 && !equal(mass,uniform()))
            || (Object.hasOwn(s.observed,scope) && mass.some((p,i) => i%2 !== Number(s.observed[scope]) && p !== 0))) {
          throw Error('invalid task-memory regime mass');
        }
      }
    } else for(const [scope,a] of Object.entries(s.arms))if(!a||!equal(Object.keys(a).sort(),['failures','successes'])
      ||[a.successes,a.failures].some(x=>!Number.isFinite(x)||x<0||x>s.tick)
      ||Object.hasOwn(s.observed,scope)&&a[s.observed[scope]?'successes':'failures']<1)throw new Error('invalid task-memory evidence counts');
    if(s.tick===0&&Object.keys(s.observed).length)throw new Error('unprepared task-memory labels');
    this.value=structuredClone(s);
  }
}
