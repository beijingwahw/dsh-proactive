import { isDeepStrictEqual as equal } from 'node:util';
import type { DriftPrior } from './file-paired-drift.js';
import { TrialMemory } from './file-paired-trial.js';

type Feedback=ReturnType<TrialMemory['condition']>;
type Quote=NonNullable<Feedback['quote']>;
type Branch={model:TrialMemory;feedback:Feedback};
type Source={index:number;decision:string;operation:string};
type Request=Source & {role:number};
type Resolve=(request:Request,decision:Readonly<{offer:Quote|null;reason:'immediate'|'support'}>)=>Request & {value:number};
type Step=Request & {value:number;coin:number};
const bins=[800,1000,1250,1251] as const;

function resolve(request:Request,read:Resolve,offer:Quote|null){
  const {value,...source}=read({...request},{offer:structuredClone(offer),reason:offer?'immediate':'support'});
  if(!equal(source,request)||!Number.isSafeInteger(value)||value<0)throw Error('wrong archived revision');
  return value;
}

// A deferred disclosure may be skipped only if actions are invariant now
// and all four hypothetical posteriors later collapse to the same state.
// The fourth symbol is open-ended. Only its bin matters to TrialMemory.
function invariant(q:Quote){
  return q.branches.length===4&&q.branches.every((b,i)=>b.symbol===i&&b.rank===q.preferred);
}

/**
 * Offline replay with a trusted, immutable archive. The caller must bind
 * actual actions and revisions to their verified native operations, and
 * maintain the same rank-based action sampler. No live or expiring reads.
 * Keep the original reservation schedule even if no disclosure is needed.
 */
export class DelayedTrial {
  private models:TrialMemory[];
  private pending?:Request;
  private cursor=0;
  private reads=0;
  private released=0;
  private phase:'plan'|'settle'|'failed'='plan';

  constructor(prior:DriftPrior,private readonly timing:'paced'|'eager'='paced'){
    if(timing!=='paced'&&timing!=='eager')throw Error('unknown disclosure timing');
    this.models=[new TrialMemory(prior,'trial')];
  }

  plan(order:number){
    if(this.phase!=='plan')throw Error('unresolved deferred action');
    this.phase='failed';
    const admissions=this.models.map(m=>m.plan(order));
    const {rank,index}=admissions[0];
    if(!admissions.every(x=>x.rank===rank&&x.index===index))throw Error('ambiguous rank');
    this.phase='settle';
    // No branch is designated as observed. Forecasts are explicitly conditional.
    return {rank,index,source:this.pending?{...this.pending}:null,
      hypotheses:admissions.map(x=>x.forecasts)};
  }

  settle(step:Step,read:Resolve){
    if(this.phase!=='settle'||step.index!==this.cursor||!step.decision||!step.operation)
      throw Error('unbound deferred action');
    // After an unresolved read only replay of the verified prefix is safe.
    this.phase='failed';
    const {index,decision,operation,role,value,coin}=step;
    // Keep an acting fork for a possible split after observing the current fact.
    const atOffer=index>=31&&index<=91&&index%4===3;
    const fork=atOffer?this.models[0].forkAction():undefined;
    let branches:Branch[]=this.models.map(model=>({model,feedback:model.condition(role,value,coin)}));
    let resolved:Request|null=null;
    let skipped:Request|null=null;
    if(this.pending&&index===this.pending.index+4){
      const source=this.pending;
      if(branches.length!==4||branches.some(b=>b.feedback.verdict?.origin!==source.index))
        throw Error('incomplete trial branches');
      if(branches.every(b=>!b.feedback.verdict!.accept)){
        // All branches restored the exact execution-only posterior. Their
        // next quotes must agree before discarding the unresolved label.
        if(!branches.every(b=>equal(b.feedback.quote,branches[0].feedback.quote)))
          throw Error('divergent trial quotes');
        this.released++;
        skipped=source;
      }else{
        throw Error('unresolved branch exceeded the disclosure deadline');
      }
      branches=[branches[0]];
      this.pending=undefined;
    }
    const q=branches[0].feedback.quote;
    if(q?.read){
      if(this.pending||branches.length!==1)throw Error('overlapping disclosures');
      const request={index,decision,operation,role:q.other};
      if(this.timing==='paced'&&invariant(q)){
        this.pending=request;
        this.models=bins.map((symbol,i)=>{
          const m=i===0?branches[0].model:fork!.forkAction();
          if(i!==0&&!equal(m.condition(role,value,coin).quote,q))throw Error('changed trial quote');
          m.advance(symbol);
          return m;
        });
      }else{
        const actual=resolve(request,read,q);
        branches[0].model.advance(actual);
        this.reads++;
        this.models=[branches[0].model];
      }
    }else{
      this.models=branches.map(b=>{b.model.advance(null);return b.model;});
    }
    if(this.pending&&index===this.pending.index+3){
      // Reserve the fourth window for its own new offer. Use the upper bound
      // on support before the fourth role or value is available.
      const source=this.pending;
      const mayAccept=source.index!==91&&this.models.some(m=>{
        const fork=m.checkpoint().trial;
        if(!fork||fork.origin!==source.index)throw Error('wrong deferred origin');
        // If even one more supporting observation cannot suffice, skip.
        return fork.support>=1;
      });
      if(mayAccept){
        const v=resolve(source,read,null);
        const selected=Number(v>800)+Number(v>1000)+Number(v>1250);
        this.models=[this.models[selected]];
        resolved=source;
        this.reads++;
        this.pending=undefined;
      }
    }
    const state=this.models[0].checkpoint();
    if(state.spent!==this.reads+this.released+Number(!!this.pending))throw Error('trial budget mismatch');
    this.cursor++;
    this.phase='plan';
    return {index,quote:q,deferred:this.pending?.index===index,skipped,resolved,
      reads:this.reads,released:this.released,reservations:state.spent,
      state:this.pending?null:state};
  }
}
