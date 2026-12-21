import {isDeepStrictEqual as equal} from 'node:util';
import {FILE_TASK_DISCOUNTS} from './file-task-discounts.js';

export interface FileTaskMemoryConfig {version:'discounted-task-evidence.v1';halfLifeTasks:number}
interface Counts {successes:number;failures:number}
export interface FileTaskMemorySnapshot extends FileTaskMemoryConfig {
  tick:number;taskAt:number|null;arms:Record<string,Counts>;observed:Record<string,boolean>;
}

/** A declared predictive model, not a change detector or a reward certificate.
 * One admitted task advances every arm. Only acquired, eligible labels add mass.
 * Beta(1,1) stays fixed; discounted evidence tends to ignorance, not to failure.
 * The original PlasticityLoop still owns calibration, costs and audit history. */
export class FileTaskMemory {
  readonly config:Readonly<FileTaskMemoryConfig>;
  private value:FileTaskMemorySnapshot;
  constructor(private readonly scopes:readonly string[],config:FileTaskMemoryConfig){
    if(!config||!equal(Object.keys(config).sort(),['halfLifeTasks','version'])||config.version!=='discounted-task-evidence.v1'
      ||!Number.isSafeInteger(config.halfLifeTasks)||config.halfLifeTasks<1||config.halfLifeTasks>128)throw new Error('invalid task-memory contract');
    this.config=Object.freeze({...config});
    this.value={...this.config,tick:0,taskAt:null,arms:Object.fromEntries(scopes.map(s=>[s,{successes:0,failures:0}])),observed:{}};
  }
  advance(at:number){
    if(!Number.isSafeInteger(at)||at<0||this.value.taskAt!==null&&at<=this.value.taskAt||!Number.isSafeInteger(this.value.tick+1))throw new Error('task-memory clock must advance once per task');
    const discount=FILE_TASK_DISCOUNTS[this.config.halfLifeTasks-1];
    for(const arm of Object.values(this.value.arms)){arm.successes*=discount;arm.failures*=discount;}
    this.value.tick++;this.value.taskAt=at;this.value.observed={};
  }
  observe(scope:string,success:boolean,taskAt:number){
    if(!this.scopes.includes(scope)||typeof success!=='boolean'||this.value.taskAt!==taskAt)throw new Error('label outside prepared task-memory clock');
    if(Object.hasOwn(this.value.observed,scope)){
      if(this.value.observed[scope]!==success)throw new Error('conflicting task-memory label');
      return;
    }
    this.value.arms[scope][success?'successes':'failures']++;
    this.value.observed[scope]=success;
  }
  predict(scope:string){const a=this.value.arms[scope];if(!a)throw new Error('unknown task-memory scope');return (1+a.successes)/(2+a.successes+a.failures);}
  snapshot(){return structuredClone(this.value);}
  restore(s:FileTaskMemorySnapshot){
    if(!s||!equal(Object.keys(s).sort(),['arms','halfLifeTasks','observed','taskAt','tick','version'])||s.version!==this.config.version||s.halfLifeTasks!==this.config.halfLifeTasks
      ||!Number.isSafeInteger(s.tick)||s.tick<0||s.tick===0&&s.taskAt!==null||s.tick>0&&(!Number.isSafeInteger(s.taskAt)||s.taskAt!<0)
      ||!s.arms||!equal(Object.keys(s.arms),this.scopes)||!s.observed||Object.keys(s.observed).some(k=>!this.scopes.includes(k)||typeof s.observed[k]!=='boolean'))throw new Error('invalid task-memory checkpoint');
    for(const [scope,a] of Object.entries(s.arms))if(!a||!equal(Object.keys(a).sort(),['failures','successes'])
      ||[a.successes,a.failures].some(x=>!Number.isFinite(x)||x<0||x>s.tick)
      ||Object.hasOwn(s.observed,scope)&&a[s.observed[scope]?'successes':'failures']<1)throw new Error('invalid task-memory evidence counts');
    if(s.tick===0&&Object.keys(s.observed).length)throw new Error('unprepared task-memory labels');
    this.value=structuredClone(s);
  }
}
