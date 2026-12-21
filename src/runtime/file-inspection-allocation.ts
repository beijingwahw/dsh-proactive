import {createHash} from 'node:crypto';
import {fileActionDistribution,FILE_ACTION_GRID,validateFileActionDraw} from './file-action-sampling.js';
import {VALID_CONFIG_CHANGE_CONTRACT as goal,FILE_INFORMATION_COST as price} from './file-change-contract.js';
import type {DirectionPrior} from './file-paired-direction.js';
import {withConsensusRegimes} from './file-paired-schedule-prior.js';

const H=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L=fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const scale=(goal.benefit+goal.failedGoal)*(H-L);
const sum=(values:number[])=>values.reduce((s,x)=>s+x,0);
const isRole=(x:number)=>x===0||x===1;
function law(x:number[],size:number){
  return Array.isArray(x)&&size>0&&x.length===size&&Array.from(x).every(v=>Number.isFinite(v)&&v>0)&&Math.abs(sum(x)-1)<1e-10;
}
function forecast(rows:number[][],w:number[]){
  return [0,1,2,3].map(k=>sum(rows.map((q,j)=>w[j]*q[k])));
}
function normalize(w:number[]){
  const z=sum(w);
  if(!(z>0))throw Error('unsupported disclosure');
  return w.map(x=>x/z);
}
function revise(rows:number[][],w:number[],k:number,hit:boolean,disclosed:boolean|null){
  return normalize(rows.map((q,j)=>w[j]*(disclosed!==null?q[disclosed?1+k:0]:hit?q[3]+q[2-k]:q[0]+q[1+k])));
}

/** Conditional value of learning the other label on a redirect. Only the
 * extra observation differs from the same-draw reference path. */
export function quoteInspection(rows:number[][],mass:number[],first:number){
  if(!isRole(first)||!Array.isArray(rows)||!law(mass,rows.length)||!Array.from(rows).every(q=>law(q,4)))
    throw Error('invalid inspection model');
  const joint=forecast(rows,mass),z=1+first;
  const rescue=joint[z],miss=rescue+joint[0];
  const next=(a:number,b:number)=>sum(rows.map((q,j)=>mass[j]*q[z]*q[a]))/b;
  const positive=next(z,rescue),negative=next(0,joint[0]);
  const conditional=rescue/miss;
  return {first,joint,net:scale*rescue-price,redirect:(H-L)*miss,conditional,
    rescued:scale*positive-price,lost:scale*negative-price,
    afterMiss:scale*(conditional*positive+(1-conditional)*negative)-price};
}
type Quote=ReturnType<typeof quoteInspection>;

/** Value under a fixed rival, fixed future order and no further updates.
 * No claim of a global planning bound for the adaptive queue. */
export function selectInspection(quotes:Quote[],start:number,horizon:number){
  if(!Array.isArray(quotes)||!quotes.length||!Number.isInteger(start)||start<0||start>=quotes.length||
     !Number.isInteger(horizon)||horizon<0||horizon>4)throw Error('invalid allocation horizon');
  for(const q of quotes){
    if(!isRole(q.first)||!law(q.joint,4)||![q.net,q.conditional,q.redirect,q.rescued,q.lost,q.afterMiss].every(Number.isFinite)||
       q.conditional<0||q.conditional>1||q.redirect<0||q.redirect>1||
       Math.abs(q.net-(scale*q.joint[1+q.first]-price))>1e-10||
       Math.abs(q.conditional*(q.rescued-q.lost)+q.lost-q.afterMiss)>1e-10)throw Error('invalid inspection quote');
  }
  const options=quotes.map((q,j)=>{
    const rival=quotes.reduce((m,x,k)=>k===j?m:Math.max(m,x.net),0);
    const after=q.conditional*Math.max(rival,q.rescued)+(1-q.conditional)*Math.max(rival,q.lost);
    const future=horizon*q.redirect*Math.max(0,after-Math.max(rival,q.afterMiss));
    return {rival,future,value:q.net+future};
  });
  const best=Math.max(...options.map(o=>o.value));
  const order=quotes.map((_,j)=>(j+start)%quotes.length);
  const winner=best>1e-10?order.find(j=>options[j].value>0&&options[j].value>=best-1e-10)!:null;
  return {winner,options};
}

export const allocationModes=['full','myopic','blind','marginal','frozen','round','static','reset','shuffle','free','retain','erase'] as const;
export type AllocationMode=typeof allocationModes[number];
export type AllocationFact={chosen:number;hit:boolean;inspected:boolean|null;draw:number};
const plain=new Set<AllocationMode>(['myopic','marginal','frozen','static','reset','free','round']);
const shadow=new Set<AllocationMode>(['blind','marginal','free','round']);
const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Weights={direct:number[];allocation:number[]};
type Window=ReturnType<InspectionAllocation['admit']>;

/** Each stream has two posteriors. The direct policy never trains on an
 * action selected because of a paid probe. The allocator sees that joint
 * event once, in place of (never in addition to) the direct failure. */
export class InspectionAllocation {
  private readonly rows:number[][];
  private readonly model:string;
  private states:Weights[];
  private cursor=0;
  private spent=0;
  private pending?:Window;
  private fresh(){
    const direct=this.rows.map(()=>1/this.rows.length);
    return {direct,allocation:direct.slice()};
  }
  constructor(prior:DirectionPrior,private readonly mode:AllocationMode,private readonly size:number){
    if(!allocationModes.includes(mode)||!Number.isSafeInteger(size)||size<1||size>64)throw Error('invalid allocation');
    withConsensusRegimes(prior); // validate the mirrored training table, keep the original 102 cells
    this.rows=structuredClone(prior.cells);
    this.model=digest([prior.corpus,this.rows]);
    this.states=Array.from({length:size},()=>this.fresh());
  }
  private admit(orders:number[]){
    const index=this.cursor,train=index<32;
    if(index>=96||!Array.isArray(orders)||orders.length!==this.size||
       !Array.from(orders).every(x=>isRole(x)&&(train||x===0)))throw Error('invalid queue orders');
    const frozenPricing=index>=64&&(this.mode==='retain'||this.mode==='erase');
    const horizon=train||plain.has(this.mode)||frozenPricing?0:Math.min(4,95-index);
    const direct=this.states.map(x=>forecast(this.rows,x.direct));
    const quotes=this.states.map((s,j)=>quoteInspection(this.rows,s.allocation,
      train?orders[j]:Number(direct[j][1]>direct[j][2]+1e-12)));
    const offset=train?0:(index-32)%this.size;
    const {options,winner}=selectInspection(quotes,offset,horizon);
    const selected=train||this.mode==='free'?null:this.mode==='round'?offset:winner;
    const candidates=['none',...quotes.map((q,j)=>j+'/s'+q.first)];
    const probabilities=candidates.map((_,j)=>Number(j===(selected===null?0:selected+1)));
    return {version:'inspection-allocation.v1',mode:this.mode,model:this.model,index,horizon,
      orders:orders.slice(),ordering:quotes.map(q=>train?[.5,.5]:[1-q.first,q.first]),
      direct,quotes,options,candidates,probabilities,selected,remaining:64-this.spent,price};
  }
  plan(orders:number[]){
    if(this.pending)throw Error('allocation already pending');
    this.pending=this.admit(orders);
    return structuredClone(this.pending);
  }
  settle(facts:AllocationFact[]){
    const a=this.pending;
    if(!a||!Array.isArray(facts)||facts.length!==this.size)throw Error('missing allocation facts');
    const evidence=Array.from(facts,(f,j)=>{
      const {chosen,hit,inspected,draw}=f;
      validateFileActionDraw(draw);
      const first=a.quotes[j].first,paid=a.selected===j;
      const role=first^Number(draw>=H*FILE_ACTION_GRID);
      const actual=first^Number(draw>=(inspected===false?L:H)*FILE_ACTION_GRID);
      if(!isRole(chosen)||typeof hit!=='boolean'||(paid?typeof inspected!=='boolean':inspected!==null)||
         actual!==chosen||(paid&&chosen===first&&hit!==inspected))throw Error('contradictory dispatch');
      const redirected=actual!==role;
      if(redirected&&(!paid||inspected!==false||role!==first))throw Error('unobserved direct label');
      return {role,hit:redirected?false:hit,disclosed:redirected?hit:null};
    });
    // Commit only after every observation and every posterior is valid.
    const next=this.states.map((s,j)=>{
      const sample=evidence[this.mode==='shuffle'?(j+this.size-1)%this.size:j];
      if(this.mode==='static'||(this.mode==='frozen'&&this.cursor>=32))return s;
      const direct=revise(this.rows,s.direct,sample.role,sample.hit,null);
      let allocation=shadow.has(this.mode)?direct:
        revise(this.rows,s.allocation,sample.role,sample.hit,sample.disclosed);
      if(this.cursor===63&&this.mode==='erase')allocation=direct;
      if(this.cursor>=64&&(this.mode==='retain'||this.mode==='erase'))allocation=s.allocation;
      return this.mode==='reset'?this.fresh():{direct,allocation};
    });
    this.states=next;
    this.spent+=Number(a.selected!==null);
    this.cursor++;
    this.pending=undefined;
    return {cursor:this.cursor,spent:this.spent,evidence,direct:next.map(s=>forecast(this.rows,s.direct)),
      allocation:next.map(s=>forecast(this.rows,s.allocation)),weights:digest(this.states)};
  }
}
