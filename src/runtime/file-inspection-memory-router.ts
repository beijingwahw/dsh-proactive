import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import type { AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample } from './file-inspection-design.js';
import { planTransition, TransitionMemory } from './file-inspection-transition.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';

type Sample=ReturnType<typeof inspectionSample>;
type Loss={direct:number;paired:number;mixture:number};
type Matrix=number[][];
type Event={key:string;facts:AllocationFact[]};
export const routes=['mixture','direct','paired','equal'] as const;
type Route=typeof routes[number];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const version='inspection-memory-router.v1' as const;
const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);

function law(q:number[]) {
  if(!Array.isArray(q) || q.length!==4 || !Array.from(q).every(p=>Number.isFinite(p) && p>0)
      || Math.abs(sum(q)-1)>1e-10)throw Error('unsupported forecast');
}

export function pairedWeight(loss:Loss) {
  if(!loss || ![loss.direct,loss.paired,loss.mixture].every(x=>Number.isFinite(x) && x>=0))
    throw Error('invalid memory scores');
  return 1/(1+Math.exp(loss.paired-loss.direct));
}

/** Both predictions are scored against the same reference role. Neither the
 * extra bit nor the possibly redirected action is a scoring target. */
export function scoreReference(loss:Loss,direct:number[],paired:number[],role:number,hit:boolean):Loss {
  law(direct);
  law(paired);
  if((role!==0 && role!==1) || typeof hit!=='boolean')throw Error('invalid common target');
  const w=pairedWeight(loss);
  const likelihood=(q:number[])=>hit?q[3]+q[2-role]:q[0]+q[1+role];
  const d=likelihood(direct),p=likelihood(paired);
  return {direct:loss.direct-Math.log(d),paired:loss.paired-Math.log(p),
    mixture:loss.mixture-Math.log((1-w)*d+w*p)};
}

function model(prior:TransitionPrior) {
  const rows=prior.cells;
  for(const q of rows)law(q);
  for(const matrix of prior.chains)for(const row of matrix)law(row);
  return new TransitionMemory(rows,prior.chains);
}

function blend(d:Matrix,p:Matrix,w:number) {
  return d.map((row,z)=>row.map((v,t)=>(1-w)*v+w*p[z][t]));
}

function validate(s:Sample) {
  if(!s || !equal(Object.keys(s).sort(),['disclosed','hit','role']) ||
      (s.role!==0 && s.role!==1) || typeof s.hit!=='boolean' ||
      (s.disclosed!==null && typeof s.disclosed!=='boolean'))throw Error('invalid history');
}

/** One common, already verified 64-date prefix. Two memories diverge only
 * after that prefix. One read per two dates. This router forecasts one step.
 * The caller must validate native facts against the original operation. */
export class InspectionMemoryRouter {
  private readonly models:{direct:TransitionMemory;paired:TransitionMemory}[];
  private losses:Loss[];
  private readonly events:Event[]=[];
  private head:string;
  private used=false;
  private pending?:ReturnType<InspectionMemoryRouter['prepare']>;

  constructor(prior:TransitionPrior,history:Sample[][],private readonly route:Route,
    private readonly scope:string) {
    const n=history?.[0]?.length;
    if(!routes.includes(route) || !/^[a-f0-9]{64}$/.test(scope) || !Array.isArray(history) ||
        history.length!==64 || !n || n>8)throw Error('invalid memory experiment');
    this.models=Array.from({length:n},()=>({direct:model(prior),paired:model(prior)}));
    for(const samples of history) {
      if(!Array.isArray(samples) || samples.length!==n)throw Error('incomplete history');
      for(const [j,s] of samples.entries()){
        validate(s);
        this.models[j].direct.advance(s);
        this.models[j].paired.advance(s);
      }
    }
    this.losses=this.models.map(()=>({direct:0,paired:0,mixture:0}));
    this.head=hash([version,prior,scope,route,history]);
  }

  private prepare() {
    const index=64+this.events.length;
    if(index>=96)throw Error('closed memory experiment');
    const experts=this.models.map(({direct,paired},j)=>{
      const d=direct.project(),p=paired.project();
      const w={direct:0,paired:1,equal:0.5,mixture:pairedWeight(this.losses[j])}[this.route];
      return {direct:d.map(sum),paired:p.map(sum),weight:w,forecast:blend(d,p,w)};
    });
    const plan=planTransition(experts.map(e=>e.forecast),1,!this.used,false,(index-32)%experts.length);
    const receipt={version,scope:this.scope,route:this.route,previous:this.head,index,experts,
      losses:structuredClone(this.losses),expires:index-index%2+2,remaining:Number(!this.used),plan};
    return {key:hash(receipt),...receipt};
  }

  plan() { return structuredClone(this.pending??=this.prepare()); }

  commit(key:string,facts:AllocationFact[]) {
    if(!Array.isArray(facts) || facts.length!==this.models.length)throw Error('incomplete memory settlement');
    const previous=this.events.at(-1);
    if(previous && key===previous.key) {
      if(!equal(previous.facts,facts))throw Error('conflicting memory settlement');
      return this.status();
    }
    const p=this.pending;
    if(!p || key!==p.key)throw Error('unbound memory settlement');
    const {actions}=p.plan.candidates[p.plan.chosen];
    const samples=Array.from(facts,(f,j)=>{
      if(!f || !equal(Object.keys(f).sort(),['chosen','draw','hit','inspected']))throw Error('invalid memory fact');
      return inspectionSample(f,actions[j]%2,actions[j]>=2);
    });
    // Score the stored offers before either expert sees the extra bit.
    const scores=samples.map(({role,hit},j)=>{
      const {direct,paired}=p.experts[j];
      return scoreReference(this.losses[j],direct,paired,role,hit);
    });
    const record={key,facts:structuredClone(facts)};
    const next=hash([this.head,record,scores]);
    samples.forEach((s,j)=>{
      this.models[j].direct.advance({...s,disclosed:null});
      this.models[j].paired.advance(s);
    });
    this.losses=scores;
    this.used=p.index%2===0 && p.plan.candidates[p.plan.chosen].selected!==null;
    this.head=next;
    this.events.push(record);
    this.pending=undefined;
    return this.status();
  }

  status() {
    return {head:this.head,cursor:64+this.events.length,used:this.used,losses:structuredClone(this.losses)};
  }

  snapshot() {
    return {version,events:structuredClone(this.events),pending:this.pending?.key??null,...this.status()};
  }

  static reopen(prior:TransitionPrior,history:Sample[][],route:Route,scope:string,
    saved:ReturnType<InspectionMemoryRouter['snapshot']>) {
    if(!saved || saved.version!==version || !Array.isArray(saved.events) || saved.events.length>32)
      throw Error('invalid memory log');
    const result=new InspectionMemoryRouter(prior,history,route,scope);
    for(const e of saved.events) {
      if(result.plan().key!==e.key)throw Error('wrong original forecast');
      result.commit(e.key,e.facts);
    }
    if(saved.pending!==null)result.plan();
    if(!equal(saved,result.snapshot()))throw Error('memory recovery mismatch');
    return result;
  }
}
