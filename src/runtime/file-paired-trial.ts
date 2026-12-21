import { DriftLearner, type DriftPrior } from './file-paired-drift.js';
import { FILE_CHANGE_CONTRACT as tariff, FILE_INFORMATION_COST as price } from './file-change-contract.js';
import { fileActionDistribution, FILE_ACTION_GRID as grid, validateFileActionDraw } from './file-action-sampling.js';

const modes=['trial','keep','expire','free','greedy','shuffle','frozen','reset','static'] as const;
export type TrialMode=typeof modes[number];
const h=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
const bit=(k:number)=>k===0||k===1;
const sum=(v:number[])=>v.reduce((a,b)=>a+b,0);
const dot=(x:number[],y:number[])=>x.reduce((s,a,i)=>s+a*y[i],0);
const rank=(q:number[])=>Number(q[1]>q[0]+1e-12);
const utility=(q:number[],k:number)=>h*q[k]+(1-h)*q[1-k];
const opportunity=(i:number)=>i>=31&&i<=91&&i%4===3;
function category(x:number) {
  if(!Number.isSafeInteger(x)||x<0)throw Error('invalid verified value');
  return Number(x>800)+Number(x>1000)+Number(x>1250);
}
type Belief=number[][];
type Trial={origin:number;role:number;support:number;logGain:number;brierGain:number;skip:Belief};
export function writeVerdict(mode:TrialMode,origin:number,role:number,support:number,logGain:number,brierGain:number) {
  if(!modes.includes(mode)||!Number.isInteger(origin)||!opportunity(origin)||!bit(role)||
     !Number.isInteger(support)||support<0||support>4||!Number.isFinite(logGain)||!Number.isFinite(brierGain))
    throw Error('invalid trial evidence');
  const reason=origin===91?'terminal':mode==='keep'?'unconditional':mode==='expire'?'temporary':
    support<2?'insufficient':logGain<=1e-10?'log-loss':brierGain<=1e-10?'brier':'supported';
  return {origin,role,support,logGain,brierGain,reason,accept:reason==='supported'||reason==='unconditional'};
}

// Compile B147's validated four-hazard model once. Forecast the sum of
// success probabilities over four future windows from a present hidden cell.
class Dynamics {
  readonly initial:number[];
  readonly horizon:number[];
  readonly current:number[];
  readonly likelihood:number[][];
  private readonly changes:number[];
  constructor(p:DriftPrior) {
    new DriftLearner(p,'free'); // same priors, normalization and grid checks
    this.changes=p.hazards.slice();
    this.initial=p.prior.flatMap(v=>p.levels.map(()=>v/5));
    this.current=p.hazards.flatMap(()=>p.levels);
    this.horizon=p.hazards.flatMap(rate=>p.levels.map(x=>
      2+(x-.5)*sum([1,2,3,4].map(l=>(1-rate)**l))));
    this.likelihood=[0,1,2,3].map(y=>p.hazards.flatMap(()=>p.emissions.map(row=>row[y])));
  }
  empty():Belief {return [this.initial.slice(),this.initial.slice()];}
  posterior(w:number[],y:number) {
    const raw=w.map((p,i)=>p*this.likelihood[y][i]);
    const prob=sum(raw);
    if(!(prob>0))throw Error('unsupported symbol');
    return {prob,mass:raw.map(x=>x/prob)};
  }
  next(pair:Belief) {
    return pair.map(w=>{
      const out:number[]=[];
      for(let c=0;c<4;c++){
        const rate=this.changes[c],offset=c*5;
        const shared=rate*sum(w.slice(offset,offset+5))/5;
        for(let i=offset;i<offset+5;i++)out.push((1-rate)*w[i]+shared);
      }
      return out;
    });
  }
  predict(m:Belief) {return m.map(w=>dot(w,this.current));}
  offer(pair:Belief,mode:TrialMode,other:number,draw:number,remaining:number){
    const scores=pair.map(w=>dot(w,this.horizon));
    const preferred=rank(scores);
    const branches=[0,1,2,3].map(y=>{
      const {prob,mass}=this.posterior(pair[other],y);
      const v=scores.slice();
      v[other]=dot(mass,this.horizon);
      const k=rank(v);
      return {symbol:y,prob,rank:k,hits:utility(v,k)};
    });
    const stop=utility(scores,preferred);
    const hits=sum(branches.map(b=>b.prob*b.hits));
    const net=(hits-stop)*(tariff.benefit+tariff.failedGoal)-price;
    const greedy=net>1e-10;
    const p=mode==='free'||mode==='frozen'||mode==='static'||mode==='reset'?0:
      mode==='greedy'?Number(greedy):greedy?7/8:1/8;
    const read=draw<grid*p;
    return {other,scores,preferred,branches,stop,hits,net,price,remaining,greedy,read,
      horizon:4,unit:tariff.unit,grid,draw,candidates:['stop','observe'],probabilities:{stop:1-p,observe:p}};
  }
}
type Quote=ReturnType<Dynamics['offer']>;
type Forecast={write:number[];skip:number[]|null};

export class TrialMemory {
  private dynamics:Dynamics;
  private pair:Belief;
  private trial:Trial|null=null;
  private cursor=0;
  private first=0;
  private spent=0;
  private pending:Forecast|null=null;
  private quote:Quote|null=null;
  private stage:'ready'|'acting'|'conditioned'='ready';
  private flip=0;
  constructor(p:DriftPrior,private readonly mode:TrialMode) {
    if(!modes.includes(mode))throw Error('invalid trial mode');
    this.dynamics=new Dynamics(p);
    this.pair=this.dynamics.empty();
  }
  plan(order:number) {
    if(this.stage!=='ready'||!bit(order)||this.cursor>=96)throw Error('invalid trial admission');
    const write=this.dynamics.predict(this.pair);
    const skip=this.trial?this.dynamics.predict(this.trial.skip):null;
    this.pending={write,skip};
    const [a,b]=write;
    const train=this.cursor<32;
    const k=train?order:this.first;
    this.stage='acting';
    return {version:'paired-trial.v1',mode:this.mode,index:this.cursor,rank:k,
      draw:train?order:null,probabilities:train?[.5,.5]:[1-k,k],
      joint:[(1-a)*(1-b),(1-a)*b,a*(1-b),a*b],expected:utility(write,k),
      forecasts:{write:write.slice(),skip:skip?.slice()??null},origin:this.trial?.origin??null,remaining:16-this.spent};
  }
  // Both filters predict before seeing the chosen observation. They see
  // exactly the same subsequent actions, including their verified failures.
  condition(role:number,value:number,draw:number,flip=0) {
    if(this.stage!=='acting'||!this.pending||!bit(role)||!bit(flip))throw Error('unmatched trial observation');
    validateFileActionDraw(draw);
    const y=category(value);
    this.flip=this.mode==='shuffle'?flip:0;
    const k=role^this.flip;
    const locked=this.mode==='static'||this.mode==='reset'||(this.mode==='frozen'&&this.cursor>=32);
    if(!locked)this.pair[k]=this.dynamics.posterior(this.pair[k],y).mass;
    let credit=null,verdict=null;
    if(this.trial){
      const t=this.trial;
      if(k===t.role){
        const hit=Number(y<2);
        const a=this.pending.write[k],b=this.pending.skip![k];
        const logGain=Math.log((hit?a:1-a)/(hit?b:1-b));
        const brierGain=(b-hit)**2-(a-hit)**2;
        t.support++;t.logGain+=logGain;t.brierGain+=brierGain;
        credit={origin:t.origin,role:k,hit,logGain,brierGain};
      }
      t.skip[k]=this.dynamics.posterior(t.skip[k],y).mass;
      if(this.cursor===t.origin+4){
        verdict=writeVerdict(this.mode,t.origin,t.role,t.support,t.logGain,t.brierGain);
        if(!verdict.accept)this.pair=t.skip;
        this.trial=null;
      }
    }
    const consider=opportunity(this.cursor)&&!(this.mode==='frozen'&&this.cursor>=32);
    this.quote=consider?this.dynamics.offer(this.pair,this.mode,1-k,draw,16-this.spent):null;
    this.pending=null;
    this.stage='conditioned';
    return {credit,verdict,quote:this.quote?{...structuredClone(this.quote),other:1-role}:null};
  }
  advance(disclosure:number|null){
    const q=this.quote;
    if(this.stage!=='conditioned'||!!q?.read!==(disclosure!==null))throw Error('unmatched disclosure');
    if(q&&disclosure!==null){
      const y=category(disclosure);
      if(this.trial||this.spent>=16)throw Error('overlapping trial');
      this.trial={origin:this.cursor,role:q.other,support:0,logGain:0,brierGain:0,skip:this.pair.slice()};
      this.pair[q.other]=this.dynamics.posterior(this.pair[q.other],y).mass;
      this.first=q.branches[y].rank;
      this.spent++;
    }else if(q)this.first=q.preferred;
    if(this.mode==='reset'||this.mode==='static'){
      this.pair=this.dynamics.empty();
      this.first=0;
    }else if(this.mode!=='frozen'||this.cursor<32){
      this.pair=this.dynamics.next(this.pair);
      if(this.trial)this.trial.skip=this.dynamics.next(this.trial.skip);
    }
    this.cursor++;
    this.stage='ready';
    this.quote=null;
  }
  forkAction() {
    if(this.stage!=='acting')throw Error('missing original forecast');
    const copy=Object.create(TrialMemory.prototype) as TrialMemory;
    Object.assign(copy,this,{pair:structuredClone(this.pair),trial:structuredClone(this.trial),
      pending:structuredClone(this.pending)});
    return copy;
  }
  checkpoint(){
    if(this.stage!=='ready')throw Error('incomplete trial window');
    return structuredClone({cursor:this.cursor,rank:this.first,spent:this.spent,mass:this.pair,trial:this.trial});
  }
}
