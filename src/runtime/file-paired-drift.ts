import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { fileActionDistribution } from './file-action-sampling.js';

export interface DriftPrior {
  corpus:string;
  hazards:number[];
  prior:number[];
  levels:number[];
  emissions:number[][];
}
const modes = ['full','free','fixed','stationary','binary','frozen','reset','shuffle','static'] as const;
export type DriftMode = typeof modes[number];
const high = fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const sum = (xs:number[]) => xs.reduce((s,x)=>s+x,0);
const bit = (x:number) => x===0 || x===1;
const distribution = (p:number[],n:number) => Array.isArray(p) && p.length===n &&
  Array.from(p).every(x=>Number.isFinite(x)&&x>0) && Math.abs(sum(p)-1)<1e-10;
const choose = (p:number[]) => Number(p[1]>p[0]+1e-12);
const value = (p:number[],k:number) => high*p[k]+(1-high)*p[1-k];

function validate(p:DriftPrior) {
  if(!p || !/^[a-f0-9]{64}$/.test(p.corpus) || !distribution(p.prior,4) ||
     !Array.isArray(p.hazards) || p.hazards.length!==4 ||
     !Array.from(p.hazards).every((h,i)=>h===[0,1/64,1/16,1/4][i]) ||
     !Array.isArray(p.levels) || p.levels.length!==5 ||
     !Array.from(p.levels).every((x,i)=>x===(2*i+1)/10) ||
     !Array.isArray(p.emissions) || p.emissions.length!==5 ||
     !Array.from(p.emissions).every((q,i)=>distribution(q,4)&&Math.abs(q[0]+q[1]-p.levels[i])<1e-10))
    throw Error('invalid drift prior');
}

// A cell is the joint mass of (persistent hazard class, current reliability).
// A change redraws reliability but never changes the hazard class.
type Mass = number[];
function initial(p:DriftPrior, stationary:boolean) {
  return Array.from({length:20},(_,i)=>(stationary?Number(i<5):p.prior[Math.floor(i/5)])/5);
}
function propagate(p:DriftPrior,w:Mass,lag=1) {
  const out:number[]=[];
  for(let h=0;h<4;h++){
    const mean=sum(w.slice(5*h,5*h+5))/5;
    const keep=(1-p.hazards[h])**lag;
    for(let j=0;j<5;j++)out.push(keep*w[5*h+j]+(1-keep)*mean);
  }
  return out;
}
function likelihood(p:DriftPrior,i:number,y:number,binary:boolean) {
  const x=p.levels[i%5];
  return binary ? (y===0?x:1-x) : p.emissions[i%5][y];
}
function update(p:DriftPrior,w:Mass,y:number,binary:boolean) {
  const raw=w.map((x,i)=>x*likelihood(p,i,y,binary));
  const prob=sum(raw);
  if(!(prob>0))throw Error('unsupported observation');
  return {prob,posterior:raw.map(x=>x/prob)};
}
function predict(p:DriftPrior,w:Mass) {
  return sum(w.map((x,i)=>x*p.levels[i%5]));
}
function project(p:DriftPrior,w:Mass) {
  return sum([1,2,3,4].map(lag=>predict(p,propagate(p,w,lag))));
}
function symbol(x:number,binary:boolean) {
  if(!Number.isSafeInteger(x) || x<0)throw Error('invalid normalized revision');
  return binary ? Number(x>1000) : Number(x>800)+Number(x>1000)+Number(x>1250);
}

function quote(p:DriftPrior,state:Mass[],other:number,mode:DriftMode,remaining:number) {
  const binary=mode==='binary';
  const scores=state.map(w=>project(p,w));
  const rank=choose(scores);
  const stop=value(scores,rank);
  const branches=Array.from({length:binary?2:4},(_,y)=>{
    const {prob,posterior}=update(p,state[other],y,binary);
    const q=scores.slice();
    q[other]=project(p,posterior);
    const first=choose(q);
    return {symbol:y,prob,rank:first,scores:q,hits:value(q,first)};
  });
  const hits=sum(branches.map(b=>b.prob*b.hits));
  const net=(hits-stop)*(tariff.benefit+tariff.failedGoal)-price;
  const read=mode==='fixed'||(!['free','reset','static','frozen'].includes(mode)&&net>1e-10);
  const candidates=['stop','observe'];
  return {horizon:4,remaining,price,unit:tariff.unit,other,scores,rank,stop,branches,hits,net,read,
    candidates,probabilities:{stop:Number(!read),observe:Number(read)}};
}
type Quote = ReturnType<typeof quote>;

/** Planning kernel for one 96-window fixed-revision task. Host must bind
 * each chosen value to the verified native operation before conditioning.
 * Policy and evidence never share a reference to mutable state. */
export class DriftLearner {
  private readonly p:DriftPrior;
  private mass:Mass[];
  private cursor=0;
  private rank=0;
  private spent=0;
  private phase:'ready'|'acting'|'observed'='ready';
  private pending:Quote|null=null;
  private unobserved=0;
  private flip=0;
  constructor(p:DriftPrior,private readonly mode:DriftMode) {
    validate(p);
    if(!modes.includes(mode))throw Error('unknown drift mode');
    this.p=structuredClone(p);
    this.mass=[initial(p,mode==='stationary'),initial(p,mode==='stationary')];
  }
  plan(trainingOrder:number) {
    if(this.phase!=='ready'||this.cursor>=96||!bit(trainingOrder))throw Error('invalid drift admission');
    const probabilities=this.mass.map(w=>predict(this.p,w));
    const [a,b]=probabilities;
    const rank=this.cursor<32?trainingOrder:this.rank;
    this.phase='acting';
    return {version:'paired-drift.v1',corpus:this.p.corpus,mode:this.mode,index:this.cursor,
      rank,draw:this.cursor<32?trainingOrder:null,probabilities:this.cursor<32?[.5,.5]:[1-rank,rank],
      joint:[(1-a)*(1-b),(1-a)*b,a*(1-b),a*b],expected:value(probabilities,rank),remaining:16-this.spent};
  }
  condition(role:number,verifiedValue:number,swap:number) {
    if(this.phase!=='acting'||!bit(role)||!bit(swap))throw Error('invalid drift feedback');
    const binary=this.mode==='binary';
    const y=symbol(verifiedValue,binary);
    this.flip=this.mode==='shuffle'?swap:0;
    const target=role^this.flip;
    this.unobserved=1-target;
    const locked=this.mode==='static'||this.mode==='reset'||(this.mode==='frozen'&&this.cursor>=32);
    if(!locked)this.mass[target]=update(this.p,this.mass[target],y,binary).posterior;
    this.pending=null;
    if(this.cursor>=31&&this.cursor<=91&&this.cursor%4===3&&
       !(this.mode==='frozen'&&this.cursor>=32)){
      const q=quote(this.p,this.mass,this.unobserved,this.mode,16-this.spent);
      this.pending={...q,other:q.other^this.flip};
    }
    this.phase='observed';
    return structuredClone(this.pending);
  }
  advance(disclosed:number|null) {
    const q=this.pending;
    if(this.phase!=='observed'||Boolean(q?.read)!==(disclosed!==null))throw Error('unmatched drift disclosure');
    const binary=this.mode==='binary';
    if(q?.read && disclosed!==null){
      const y=symbol(disclosed,binary);
      if(this.spent>=16)throw Error('exhausted drift budget');
      this.mass[this.unobserved]=update(this.p,this.mass[this.unobserved],y,binary).posterior;
      this.rank=q.branches[y].rank;
      this.spent++;
    }else if(q && !(this.mode==='frozen'&&this.cursor>=32)){
      this.rank=q.rank;
    }
    if(this.mode==='reset'||this.mode==='static'){
      this.mass=[initial(this.p,false),initial(this.p,false)];
      this.rank=0;
    }else if(this.mode!=='frozen'||this.cursor<32){
      this.mass=this.mass.map(w=>propagate(this.p,w));
    }
    this.cursor++;
    this.phase='ready';
    this.pending=null;
  }
  // Isolate the observation until the host has validated any paid result.
  forkAction() {
    if(this.phase!=='acting')throw Error('no pending drift action');
    const child=new DriftLearner(this.p,this.mode);
    child.mass=structuredClone(this.mass);
    child.rank=this.rank;
    child.spent=this.spent;
    child.cursor=this.cursor;
    child.phase=this.phase;
    return child;
  }
  checkpoint() {
    if(this.phase!=='ready')throw Error('incomplete drift transaction');
    return {cursor:this.cursor,spent:this.spent,rank:this.rank,mass:structuredClone(this.mass)};
  }
}
