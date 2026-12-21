import { createHash } from 'node:crypto';
import { validateFileActionDraw } from './file-action-sampling.js';
import type { AllocationFact } from './file-inspection-allocation.js';
import { inspectionSample } from './file-inspection-design.js';
import { InspectionTrial as History } from './file-inspection-adaptive.js';
import { planTransition, TransitionMemory } from './file-inspection-transition.js';
import type { TransitionPrior } from './file-inspection-transition-trial.js';
import { releaseProbability, chooseOpening, excursionInterval, type Opening } from './file-inspection-excursion.js';

export const modes=['adaptive','random','paired','direct','frozen','reset','static','shuffle','never'] as const;
export type TrialMode=typeof modes[number];
const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

export class InspectionTrial {
  private readonly history:History;
  private readonly models:{direct:TransitionMemory;paired:TransitionMemory}[];
  private index=0;
  private reads=0;
  private prefix='';
  private used=false;
  private interval={lower:0,upper:0};
  private opening?:Opening;
  private pending?:ReturnType<InspectionTrial['plan']>;

  constructor(prior:TransitionPrior,private readonly mode:TrialMode,streams:string[],scope:string){
    if(!modes.includes(mode))throw Error('invalid excursion policy');
    this.history=new History(prior,'none',streams.slice(),scope);
    const fresh=()=>new TransitionMemory(prior.cells,prior.chains);
    this.models=streams.map(()=>({direct:fresh(),paired:fresh()}));
  }

  private digest(){return hash(this.models.map(m=>[m.direct.snapshot(),m.paired.snapshot()]));}

  plan(orders:number[],coin:number){
    validateFileActionDraw(coin);
    const i=this.index,mode=this.mode,n=this.models.length;
    if(this.pending || i>=96 || !Array.isArray(orders) || orders.length!==n ||
       !Array.from(orders).every(x=>x===0 || (i<32&&x===1)))throw Error('invalid excursion admission');
    const common={version:'inspection-excursion.v1' as const,mode,remaining:32-this.reads,
      prefix:this.prefix,interval:{...this.interval}};
    if(i<64){
      const plan={...this.history.plan(orders,coin),...common,window:null,block:null};
      this.pending=structuredClone(plan);
      return plan;
    }
    const opening=i%2===0;
    const allowed=opening && mode!=='never';
    const propose=(which:'direct'|'paired')=>planTransition(
      this.models.map(m=>m[which].project()),1,allowed,false,(i-32)%n);
    const paired=propose('paired');
    const direct=opening?propose('direct'):paired;
    const probability=!opening?1:mode==='adaptive'?releaseProbability(this.interval):
      mode==='random'?0.5:mode==='direct'?0:1;
    const assignment=chooseOpening(direct.candidates[direct.chosen].actions,
      paired.candidates[paired.chosen].actions,probability,coin);
    const {actions,readProbabilities}=assignment;
    const forecasts=(assignment.assigned?paired:direct).forecasts;
    const selected=actions.findIndex(a=>a>=2);
    const quotes=forecasts.map((joint,j)=>({first:actions[j]%2,joint}));
    if(selected>=0 && (this.used || !allowed || common.remaining<1))throw Error('invalid probe');
    const window={direct,paired,assignment};
    const plan={...common,index:i,phase:'future' as const,orders:orders.slice(),coin,model:this.digest(),
      block:{start:i-i%2,expires:i-i%2+2,remaining:Number(allowed)},window,
      selected:selected<0?null:selected,quotes,ordering:quotes.map(q=>[1-q.first,q.first]),readProbabilities};
    this.pending=structuredClone(plan);
    return plan;
  }

  settle(facts:AllocationFact[]){
    const p=this.pending,i=this.index,n=this.models.length,mode=this.mode;
    if(!p || !Array.isArray(facts) || facts.length!==n)throw Error('missing excursion result');
    const samples=Array.from(facts,(f,j)=>inspectionSample(f,p.quotes[j].first,p.selected===j));
    let evidence:ReturnType<typeof excursionInterval>|null=null;
    if(i<64)this.prefix=this.history.settle(facts).directWeights;
    else if(p.window && ['adaptive','random','paired','direct'].includes(mode)){
      const {direct,paired,assignment}=p.window;
      if(i%2===0){
        this.opening={direct:direct.candidates[direct.chosen].actions,paired:paired.candidates[paired.chosen].actions,
          tables:paired.tables,chosen:assignment.actions,facts:structuredClone(facts)};
      }else{
        if(!this.opening)throw Error('missing opening receipt');
        evidence=excursionInterval(this.opening,assignment.actions,facts);
        this.interval={lower:this.interval.lower+evidence.total.lower,upper:this.interval.upper+evidence.total.upper};
        this.opening=undefined;
      }
    }
    if(i<64 || (mode!=='frozen' && mode!=='static')){
      this.models.forEach(({direct,paired},j)=>{
        const s=samples[i>=64 && mode==='shuffle'?(j+n-1)%n:j];
        direct.advance(i>=64?{...s,disclosed:null}:s);
        paired.advance(s);
        if(i===63 && mode==='static' || i>=63 && mode==='reset'){direct.reset();paired.reset();}
      });
    }
    this.reads+=Number(p.selected!==null);
    this.used=i>=64 && i%2===0 && p.selected!==null;
    this.pending=undefined;
    return {cursor:++this.index,reads:this.reads,spent:this.used,samples,weights:this.digest(),
      directWeights:this.prefix,evidence,interval:{...this.interval}};
  }
}
