import { DriftLearner, type DriftPrior } from './file-paired-drift.js';
import { fileActionDistribution } from './file-action-sampling.js';

const high=fileActionDistribution(['s0','s1'],'s0').probabilities.s0;
type Offer=NonNullable<ReturnType<DriftLearner['condition']>>;

function category(v:number) {
  if(!Number.isSafeInteger(v)||v<0)throw Error('invalid disclosed revision');
  return Number(v>800)+Number(v>1000)+Number(v>1250);
}

/** Experimental fixed-file policy. The learner observes only verified
 * actions. The paid symbol sets a temporary rank and has no direct write to
 * the learner. Indirect effects through the actions remain observable. */
export class TransientFilePolicy {
  private readonly learner:DriftLearner;
  private used=0;
  private offer:Offer|null=null;
  private override:{rank:number;from:number;through:number}|null=null;
  private index=0;
  private stage:'ready'|'acting'|'observed'='ready';

  constructor(prior:DriftPrior) {
    this.learner=new DriftLearner(prior,'free');
  }
  plan(draw:number) {
    if(this.stage!=='ready')throw Error('pending transient window');
    const p=this.learner.plan(draw);
    const rank=this.override?.rank??p.rank;
    const success=[p.joint[2]+p.joint[3],p.joint[1]+p.joint[3]];
    this.stage='acting';
    return {...p,version:'paired-transient.v1',mode:'transient',rank,
      probabilities:p.index<32?p.probabilities:[1-rank,rank],
      expected:high*success[rank]+(1-high)*success[1-rank],
      temporary:this.override?{...this.override}:null,remaining:16-this.used};
  }
  condition(role:number,value:number) {
    if(this.stage!=='acting')throw Error('unexpected transient feedback');
    const q=this.learner.condition(role,value,0);
    this.stage='observed';
    if(q){
      const read=q.net>1e-10;
      this.offer={...q,read,remaining:16-this.used,
        probabilities:{stop:Number(!read),observe:Number(read)}};
    }
    return structuredClone(this.offer);
  }
  advance(value:number|null) {
    const q=this.offer;
    if(this.stage!=='observed'||!!q?.read!==(value!==null))throw Error('wrong transient disclosure');
    const rewardRank=value!==null&&q ? q.branches[category(value)].rank : null;
    this.learner.advance(null);
    if(this.override?.through===this.index)this.override=null;
    if(rewardRank!==null){
      this.used++;
      this.override={rank:rewardRank,from:this.index+1,through:this.index+4};
    }
    this.offer=null;
    this.index++;
    this.stage='ready';
  }
  checkpoint() {
    if(this.stage!=='ready')throw Error('incomplete transient window');
    return {observations:this.used,temporary:this.override?{...this.override}:null,
      executionModel:this.learner.checkpoint()};
  }
}
