import {performance} from 'node:perf_hooks';
type Cpu={user:number;system:number};
type Source={cpu:()=>Cpu;wall:()=>number;calendar?:()=>number};
type Reading={cpu:Cpu;wall:number;calendarAt:number};
export interface TaskResourcePhase {name:string;start:Reading;end:Reading;cpuMs:number;elapsedMs:number;error?:string}
/** Single-process, single-owner envelope. All CPU between task entry and exit is
 * charged, including waiting, journaling and unnamed work. Named phases are an
 * attribution view, not the total. Limits are checked before native dispatch;
 * synchronous calls cannot be hard-preempted and overruns stay observable. */
export class TaskResourceMeter {
  private readonly start:Reading;private end?:Reading;private active=false;private phases:TaskResourcePhase[]=[];
  constructor(readonly budget:{cpuMs:number;wallMs:number},private readonly source:Source={cpu:()=>process.cpuUsage(),wall:()=>performance.now()}){
    this.budget=Object.freeze({...budget});
    if(!Number.isFinite(this.budget.cpuMs)||this.budget.cpuMs<=0||!Number.isFinite(this.budget.wallMs)||this.budget.wallMs<=0)throw new Error('invalid resource budget');this.start=this.read();
  }
  private read():Reading{const cpu=this.source.cpu(),wall=this.source.wall(),calendarAt=this.source.calendar?.()??Date.now();if(!Number.isFinite(wall)||wall<0||!Number.isSafeInteger(calendarAt)||calendarAt<0||[cpu.user,cpu.system].some(n=>!Number.isSafeInteger(n)||n<0))throw new Error('invalid resource clock');return {cpu:{...cpu},wall,calendarAt};}
  private diff(start:Reading,end:Reading){const cpuMs=(end.cpu.user+end.cpu.system-start.cpu.user-start.cpu.system)/1000,elapsedMs=end.wall-start.wall;if(cpuMs<0||elapsedMs<0)throw new Error('resource clocks moved backwards');return {cpuMs,elapsedMs};}
  async phase<T>(name:string,fn:()=>T|Promise<T>):Promise<T>{
    if(this.end||this.active||!name||this.phases.some(p=>p.name===name))throw new Error('invalid overlapping resource phase');
    this.active=true;const start=this.read();let error:string|undefined;
    try{return await fn();}catch(e){error=e instanceof Error?e.message:String(e);throw e;}
    finally{const end=this.read();this.phases.push({name,start,end,...this.diff(start,end),...(error?{error}:{})});this.active=false;}
  }
  snapshot(){
    const end=this.end??this.read(),total=this.diff(this.start,end),phaseCpuMs=this.phases.reduce((n,p)=>n+p.cpuMs,0),phaseWallMs=this.phases.reduce((n,p)=>n+p.elapsedMs,0);
    return structuredClone({start:this.start,end,...total,phaseCpuMs,phaseWallMs,outsidePhaseCpuMs:total.cpuMs-phaseCpuMs,outsidePhaseWallMs:total.elapsedMs-phaseWallMs,budget:this.budget,phases:this.phases,
      withinBudget:total.cpuMs<=this.budget.cpuMs&&total.elapsedMs<=this.budget.wallMs});
  }
  withinBudget(){return this.snapshot().withinBudget;}
  finish(){if(this.active)throw new Error('task phase still running');this.end??=this.read();return this.snapshot();}
}
