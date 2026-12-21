import {forecastInspection} from './file-inspection-horizon.js';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {outcomeSupport,rescueOffer,signalMask} from './file-inspection-support.js';
import {TransitionMemory} from './file-inspection-transition.js';
import {inspectionSample} from './file-inspection-design.js';
import type {TransitionPrior} from './file-inspection-transition-trial.js';
import type {AllocationFact} from './file-inspection-allocation.js';
import {FILE_INFORMATION_COST} from './file-change-contract.js';

const modes=['prudent','myopic','support','lookahead','masked','frozen','shuffle','reset','static','never'] as const;
type Mode=typeof modes[number];
type Sample=ReturnType<typeof inspectionSample>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const id=(v:string)=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const version='inspection-rollout.v1';
type Receipt={key:string;binding:string;fact:AllocationFact};
type Config={scope:string;mode:Mode;flips:number[]};
const marginal=(m:TransitionMemory)=>m.project().map(q=>q.reduce((a,b)=>a+b,0));

/** One stream. A paid observation can change the offer on a later date,
 * never the direct learner's feedback. The caller authenticates the
 * native task and attachment before supplying a receipt. */
export class InspectionRollout {
  private readonly direct:TransitionMemory;
  private readonly prior:TransitionPrior;
  private readonly c:Config;
  private readonly masks:number[]=[];
  private head:string;
  private readonly events:Receipt[]=[];
  private pending?:ReturnType<InspectionRollout['prepare']>;
  private reads=0;
  private rescues=0;
  constructor(prior:TransitionPrior,history:Sample[],c:Config){
    if(!c||!id(c.scope)||!modes.includes(c.mode)||!Array.isArray(c.flips)||c.flips.length!==32||
       !Array.from(c.flips).every(x=>x===0||x===1)||!Array.isArray(history)||history.length!==64)
      throw Error('invalid purchase configuration');
    this.c=structuredClone(c);
    this.direct=new TransitionMemory(prior.cells,prior.chains);
    this.prior=structuredClone(prior);
    for(const sample of history){
      const mask=signalMask(sample);
      if(c.mode==='static'||c.mode==='reset')continue;
      this.direct.advance(sample);
      this.masks.push(mask);
    }
    this.head=hash([version,prior,history,this.c]);
  }
  private prepare(){
    const index=64+this.events.length;
    if(index>=96)throw Error('purchase trial closed');
    const mode=this.c.mode;
    const ranking=marginal(this.direct);
    const first=Number(ranking[1]>ranking[2]+1e-12);
    const estimate=outcomeSupport(this.masks);
    const law=estimate.law;
    const quote=rescueOffer(law,first);
    const available=index%2===1&&mode!=='never'&&this.reads<16;
    const risk=mode==='support'||mode==='lookahead'?0:1;
    // The masked ablation removes the extra bit on write only. Shuffle
    // perturbs attribution on write. Neither changes the planning rule.
    const future=index<95&&this.reads<15&&
      !['support','myopic','frozen','static','reset'].includes(mode);
    const rollout=available?forecastInspection(this.masks,this.prior,this.direct,risk,future):null;
    const paid=rollout!==null&&rollout.total>1e-10;
    const plan={version,mode,scope:this.c.scope,index,previous:this.head,first,ranking,law,
      support:estimate.support,quote,rollout,available,remaining:16-this.reads,
      candidates:available?[first,first+2]:[first],
      probabilities:available?[Number(!paid),Number(paid)]:[1],
      action:first+2*Number(paid),cost:paid?FILE_INFORMATION_COST:0};
    return {plan,key:hash(plan)};
  }
  plan(){
    this.pending??=this.prepare();
    return structuredClone(this.pending);
  }
  settle(event:Receipt){
    if(!event||!id(event.key)||!id(event.binding)||!same(Object.keys(event).sort(),['binding','fact','key']))
      throw Error('invalid receipt');
    const prior=this.events.find(r=>r.key===event.key||r.binding===event.binding);
    if(prior){
      if(!same(event,prior))throw Error('conflicting receipt');
      return this.status();
    }
    if(!this.pending||this.pending.key!==event.key)throw Error('wrong decision');
    const {plan:p}=this.pending;
    const {fact:f}=event;
    if(!f||!same(Object.keys(f).sort(),['chosen','draw','hit','inspected']))throw Error('invalid native fact');
    const s=inspectionSample(f,p.first,p.action>=2);
    const learned=p.mode==='shuffle'?{...s,role:s.role^this.c.flips[p.index-64]}:s;
    const ref={...learned,disclosed:null};
    if(!['frozen','static'].includes(p.mode)){
      this.direct.advance(ref);
      this.masks.push(signalMask(p.mode==='masked'?ref:learned));
      if(p.mode==='reset'){
        this.direct.reset();
        this.masks.length=0;
      }
    }
    this.reads+=Number(p.action>=2);
    this.rescues+=Number(f.hit)-Number(s.hit);
    // Canonicalize object order at the receipt boundary.
    const receipt={key:event.key,binding:event.binding,
      fact:{chosen:f.chosen,draw:f.draw,hit:f.hit,inspected:f.inspected}};
    this.head=hash([this.head,receipt,s]);
    this.events.push(receipt);
    this.pending=undefined;
    return this.status();
  }
  status(){
    return {version,head:this.head,cursor:64+this.events.length,reads:this.reads,rescues:this.rescues,
      gainTenths:105*this.rescues-4*this.reads};
  }
  snapshot(){
    return {...this.status(),pending:structuredClone(this.pending??null),events:structuredClone(this.events),
      masks:this.masks.slice(),ranking:marginal(this.direct)};
  }
  static reopen(prior:TransitionPrior,history:Sample[],c:Config,saved:ReturnType<InspectionRollout['snapshot']>){
    if(!saved||!Array.isArray(saved.events)||saved.events.length>32)throw Error('invalid purchase snapshot');
    const learner=new InspectionRollout(prior,history,c);
    for(const e of saved.events){
      if(learner.plan().key!==e.key)throw Error('invalid purchase journal');
      learner.settle(e);
    }
    if(saved.pending!==null)learner.plan();
    if(!same(saved,learner.snapshot()))throw Error('inconsistent purchase recovery');
    return learner;
  }
}
