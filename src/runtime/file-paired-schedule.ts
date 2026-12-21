import { createHash } from 'node:crypto';
import { fileActionDistribution } from './file-action-sampling.js';
import { FILE_INFORMATION_COST as price, VALID_CONFIG_CHANGE_CONTRACT as tariff } from './file-change-contract.js';
import type { DirectionPrior } from './file-paired-direction.js';
import { decodeSelection } from './file-paired-write.js';

const modes = ['adaptive','early','late','independent','free','actual','frozen','static','reset','shuffle'] as const;
export type ScheduleMode = typeof modes[number];
const labels = ['direct:s0','direct:s1','inspect:s0','inspect:s1'];
const H = fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const L = fileActionDistribution(['s0','s1'],'s1').probabilities.s0;
const unit = tariff.benefit + tariff.failedGoal;
const sum = (v:number[]) => v.reduce((a,b)=>a+b,0);
const role = (k:number) => k===0 || k===1;
const dist = (p:number[],n:number) => Array.isArray(p) && p.length===n &&
  Array.from(p).every(x=>Number.isFinite(x)&&x>0) && Math.abs(sum(p)-1)<1e-10;
const check = (rows:number[][],mass:number[],mode:ScheduleMode) => {
  if(!modes.includes(mode)||!Array.isArray(rows)||!rows.length||!Array.from(rows).every(r=>dist(r,4))||
    !dist(mass,rows.length)) throw Error('invalid schedule prior');
};
function hit(q:number[],first:number) {
  return q[3]+H*q[2-first]+(1-H)*q[1+first];
}
function prefer(q:number[]) {
  return Number(hit(q,1)>hit(q,0)+5e-11);
}
function product(q:number[]) {
  const a=q[2]+q[3],b=q[1]+q[3];
  return [(1-a)*(1-b),(1-a)*b,a*(1-b),a*b];
}
// 0..3 = both observed (00,01,10,11). 4..7 = one observed (0-,1-,-0,-1).
function likelihood(q:number[],s:number) {
  if(s<4)return q[s];
  return s===4?q[0]+q[1]:s===5?q[2]+q[3]:s===6?q[0]+q[2]:q[1]+q[3];
}
function observe(rows:number[][],w:number[],s:number) {
  const v=w.map((p,i)=>p*likelihood(rows[i],s));
  const z=sum(v);
  if(!(z>0))throw Error('unsupported schedule symbol');
  return v.map(x=>x/z);
}
function project(rows:number[][],w:number[]) {
  const q=[0,0,0,0];
  for(let i=0;i<w.length;i++)for(let z=0;z<4;z++)q[z]+=rows[i][z]*w[i];
  return q;
}
function visible(q:number[],action:number) {
  const k=action%2;
  const out:number[]=[];
  if(action<2) {
    for(let s=4;s<8;s++)out[s]=likelihood(q,s)*(Math.floor(s/2)-2===k?H:1-H);
  }else {
    // Same-role execution reveals one bit. The other execution discloses both.
    for(let z=0;z<4;z++)out[z]=q[z]*(1-((z>>(1-k))&1?H:L));
    out[4+2*k]=likelihood(q,4+2*k)*L;
    out[5+2*k]=likelihood(q,5+2*k)*H;
  }
  return out;
}
type Quote={action:number;hits:number;reads:number;net:number};
type Option=Quote & {now:number;branches:{symbol:number;prob:number;next:number}[]};
type Schedule=Quote & {options:Option[]};

/** Bayes planning under a fixed latent cell table. Up to two decision
 * stages share one read. Then commit to a single order for two tasks.
 * Table indices are never observable. Only the realised symbol may select
 * the next action. All estimates refer to an intact learning policy. */
function solve(rows:number[][],mass:number[],steps:number,available:boolean,mode:ScheduleMode):Schedule {
  const cache=new Map<number,number[]>();
  function joint(path:number[]) {
    if(!path.length)return project(rows,mass);
    const key=path.length===1?path[0]:8+8*Math.min(...path)+Math.max(...path);
    let q=cache.get(key);
    if(!q){
      const v=[0,0,0,0];
      for(let i=0;i<mass.length;i++){
        const row=rows[i];
        let p=mass[i]*likelihood(row,path[0]);
        if(path.length===2)p*=likelihood(row,path[1]);
        for(let z=0;z<4;z++)v[z]+=p*row[z];
      }
      const z=sum(v);
      if(!(z>0))throw Error('unsupported schedule path');
      q=v.map(x=>x/z);
      cache.set(key,q);
    }
    return q;
  }
  function visit(path:number[],n:number,left:boolean):Schedule {
    const q=joint(path);
    if(!n){
      const action=prefer(q),hits=2*hit(q,action);
      return {action,hits,reads:0,net:unit*hits-2*tariff.maxTaskCredits,options:[]};
    }
    const canBuy=left&&mode!=='free'&&!(mode==='early'&&n===1)&&!(mode==='late'&&n===2);
    const options:Option[]=[];
    for(let a=0;a<(canBuy?4:2);a++){
      const now=hit(q,a%2)+(a>=2?(H-L)*q[1+a%2]:0);
      const branches:Option['branches']=[];
      let hits=now,reads=Number(a>=2);
      visible(q,a).forEach((prob,symbol)=>{
        const next=visit([...path,symbol],n-1,left&&a<2);
        hits+=prob*next.hits;
        reads+=prob*next.reads;
        branches.push({symbol,prob,next:next.action});
      });
      options.push({action:a,now,hits,reads,net:unit*hits-(n+2)*tariff.maxTaskCredits-price*reads,branches});
    }
    const best=Math.max(...options.map(o=>o.net));
    const {action,hits,reads,net}=options.find(o=>o.net>=best-1e-10)!;
    return {action,hits,reads,net,options};
  }
  return visit([],steps,available);
}

export function priceSchedule(rows:number[][],mass:number[],steps:number,available:boolean,mode:ScheduleMode) {
  check(rows,mass,mode);
  if((steps!==1&&steps!==2)||typeof available!=='boolean')throw Error('invalid schedule horizon');
  return solve(rows,mass,steps,available,mode);
}

function bit(value:number) {
  if(!Number.isSafeInteger(value)||value<0)throw Error('missing numeric evidence');
  return Number(value<=1000);
}

export class ScheduleMemory {
  private readonly rows:number[][];
  private readonly model:string;
  private mass:number[];
  private cursor=0;
  private spent=0;
  private used=false;
  private locked=0;
  private pending?:{action:number};

  constructor(prior:DirectionPrior,private readonly mode:ScheduleMode) {
    if(!prior||!/^[a-f0-9]{64}$/.test(prior.corpus)||prior.hazard!==0||!Array.isArray(prior.cells))
      throw Error('requires a stationary paired model');
    this.mass=prior.cells.map(()=>1/prior.cells.length);
    check(prior.cells,this.mass,mode);
    this.rows=mode==='independent'?prior.cells.map(product):structuredClone(prior.cells);
    this.model=createHash('sha256').update(JSON.stringify([prior.corpus,this.rows])).digest('hex');
  }

  plan(order:number) {
    const index=this.cursor, train=index<32, stage=index%4;
    if(this.pending||index>=96||!role(order)||(!train&&order!==0))throw Error('invalid schedule admission');
    const joint=project(this.rows,this.mass);
    const quote=!train&&stage<2?solve(this.rows,this.mass,2-stage,!this.used,this.mode):null;
    const action=train?order:quote?.action??this.locked;
    const first=action%2;
    const candidates=labels.slice(0,quote?.options.length??2);
    const probabilities=candidates.map((_,i)=>train?.5:Number(i===action));
    this.pending={action};
    return {version:'paired-schedule.v1',model:this.model,mode:this.mode,index,order:train?order:null,
      first,action,choice:action<2?0:first+1,candidates,probabilities,joint,quote,
      price,remaining:16-this.spent,used:this.used,locked:this.locked};
  }

  settle(chosen:number,value:number,inspected:number|null,draw:number,flip=0) {
    if(!this.pending||!role(flip)||(flip&&this.mode!=='shuffle'))throw Error('missing schedule admission');
    const {action}=this.pending, first=action%2, paid=action>=2;
    if(paid!==(inspected!==null))throw Error('missing schedule evidence');
    const inferred=decodeSelection(first,chosen,draw,paid);
    const actual=bit(value),extra=inspected===null?null:bit(inspected);
    if((inferred!==null&&Number(inferred)!==extra)||(paid&&chosen===first&&value!==inspected))
      throw Error('conflicting schedule evidence');
    const k=chosen^flip;
    const symbol=extra!==null&&chosen!==first&&this.mode!=='actual'?
      (k?2*extra+actual:2*actual+extra):4+2*k+actual;
    const i=this.cursor;
    const frozen=this.mode==='static'||(i>=32&&this.mode==='frozen');
    const next=frozen?this.mass:observe(this.rows,this.mass,symbol);
    this.mass=this.mode==='reset'?this.rows.map(()=>1/this.rows.length):next;
    if(i>=32&&i%4===1)this.locked=prefer(project(this.rows,this.mass));
    this.used=i%4===3?false:this.used||paid;
    this.spent+=Number(paid);
    this.cursor++;
    this.pending=undefined;
    return {cursor:this.cursor,spent:this.spent,used:this.used,locked:this.locked,flip,
      inferred,symbol,frozen,posterior:project(this.rows,this.mass)};
  }
}
