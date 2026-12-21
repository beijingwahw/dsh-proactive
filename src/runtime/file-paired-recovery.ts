import {createHash} from 'node:crypto';
import {fileActionDistribution} from './file-action-sampling.js';
import {FILE_INFORMATION_COST,VALID_CONFIG_CHANGE_CONTRACT as goal} from './file-change-contract.js';
import {decodeSelection} from './file-paired-write.js';
import {priceSchedule} from './file-paired-schedule.js';
import {withConsensusRegimes} from './file-paired-schedule-prior.js';
import type {DirectionPrior} from './file-paired-direction.js';

const modes=['full','rotate','patrol','baseline','original','free','actual','frozen','static','reset','shuffle'] as const;
export type RecoveryMode=typeof modes[number];
const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const labels=['direct:s0','direct:s1','inspect:s0','inspect:s1'];
const role=(x:number)=>x===0||x===1;
const total=(x:number[])=>x.reduce((a,b)=>a+b,0);
const rate=(q:number[],k:number)=>q[3]+H*q[2-k]+(1-H)*q[1+k];
function project(rows:number[][],mass:number[]){
  return [0,1,2,3].map(z=>total(rows.map((q,i)=>q[z]*mass[i])));
}
function accepted(v:number){
  if(!Number.isSafeInteger(v)||v<0)throw Error('unavailable numeric revision');
  return Number(v<=1000);
}

/** Preserve the stationary planner as the comparator. When visible failures
 * persist, periodically buy a check and use ordinary outcomes to sample the
 * other role in between. There is no assumption of controllable dispatch. */
export class RecoveryMemory {
  private readonly cells:number[][];
  private readonly model:string;
  private mass:number[];
  private cursor=0;
  private used=false;
  private spent=0;
  private misses=0;
  private last:number|null=null;
  private locked=0;
  private pending?:number;
  constructor(prior:DirectionPrior,private readonly mode:RecoveryMode){
    if(!modes.includes(mode))throw Error('invalid recovery policy');
    const expanded=withConsensusRegimes(prior);
    this.cells=mode==='original'?structuredClone(prior.cells):expanded.cells;
    this.model=createHash('sha256').update(JSON.stringify([prior.corpus,this.cells])).digest('hex');
    this.mass=this.cells.map(()=>1/this.cells.length);
  }

  plan(order:number){
    const index=this.cursor,train=index<32,slot=index%4;
    if(index>=96||this.pending!==undefined||!role(order)||(!train&&order!==0))
      throw Error('invalid recovery admission');
    const joint=project(this.cells,this.mass);
    const quote=!train&&slot<2?priceSchedule(this.cells,this.mass,2-slot,!this.used,
      this.mode==='free'?'free':'adaptive'):null;
    const reference=train?order:quote?.action??this.locked;
    const drought=!train&&this.misses>=4;
    const enabled=drought&&this.mode!=='baseline'&&this.mode!=='original';
    const patrol=enabled&&index%8===0&&this.mode!=='rotate'&&this.mode!=='free';
    let action=reference;
    if(reference<2&&enabled){
      if(patrol)action=2+reference;
      else if(this.mode!=='patrol'&&this.last!==null)action=1-this.last;
    }
    const candidates=labels.slice(0,quote?.options.length??2);
    if(action>=candidates.length||(action>=2&&(this.used||this.spent>=16)))throw Error('invalid inspection budget');
    const probabilities=candidates.map((_,i)=>train?0.5:Number(i===action));
    const oneStep=candidates.map((_,j)=>{
      const k=j%2;
      const hit=rate(joint,k)+(j>=2?(H-L)*joint[1+k]:0);
      const net=hit*(goal.benefit+goal.failedGoal)-goal.maxTaskCredits-(j>=2?FILE_INFORMATION_COST:0);
      return {hit,net};
    });
    this.pending=action;
    return {version:'paired-recovery.v1',mode:this.mode,model:this.model,index,order:train?order:null,
      first:action%2,action,choice:action<2?0:action-1,candidates,probabilities,joint,oneStep,
      reference,quote,misses:this.misses,last:this.last,drought,patrol,
      price:FILE_INFORMATION_COST,remaining:16-this.spent,used:this.used,locked:this.locked};
  }

  settle(chosen:number,value:number,inspected:number|null,draw:number,flip=0){
    const action=this.pending;
    if(action===undefined||!role(flip)||(flip&&this.mode!=='shuffle'))throw Error('missing recovery admission');
    const paid=action>=2,first=action%2;
    if(paid!==(inspected!==null))throw Error('missing recovery evidence');
    const inferred=decodeSelection(first,chosen,draw,paid);
    const hit=accepted(value);
    const extra=inspected===null?null:accepted(inspected);
    if((inferred!==null&&Number(inferred)!==extra)||(paid&&chosen===first&&value!==inspected))
      throw Error('conflicting recovery evidence');
    const k=chosen^flip;
    const dual=extra!==null&&chosen!==first&&this.mode!=='actual';
    const symbol=dual?(k?2*extra+hit:2*hit+extra):4+2*k+hit;
    const frozen=this.mode==='static'||(this.mode==='frozen'&&this.cursor>=32);
    let next=this.mass;
    if(!frozen){
      const w=this.cells.map((q,i)=>{
        const p=dual?q[symbol]:hit?q[2-k]+q[3]:q[0]+q[1+k];
        return this.mass[i]*p;
      });
      const z=total(w);
      if(!(z>0))throw Error('unsupported feedback');
      next=w.map(x=>x/z);
    }
    if(this.mode==='reset')next=this.cells.map(()=>1/this.cells.length);
    const posterior=project(this.cells,next);
    if(!frozen){
      this.last=this.mode==='reset'?null:k;
      this.misses=this.mode==='reset'||hit||(dual&&extra)?0:this.misses+1;
    }
    this.mass=next;
    if(this.cursor>=32&&this.cursor%4===1)this.locked=Number(rate(posterior,1)>rate(posterior,0)+5e-11);
    this.used=this.cursor%4===3?false:this.used||paid;
    this.spent+=Number(paid);
    this.cursor++;
    this.pending=undefined;
    return {cursor:this.cursor,spent:this.spent,used:this.used,locked:this.locked,misses:this.misses,
      last:this.last,flip,inferred,symbol,frozen,posterior};
  }
}
