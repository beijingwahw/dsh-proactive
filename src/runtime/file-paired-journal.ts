import {isDeepStrictEqual as equal} from 'node:util';
import {PairedFileStream,type StreamConfig} from './file-paired-stream.js';
import {FileChangeDomain} from './file-change-domain.js';

import { fileActionDistribution } from './file-action-sampling.js';
import { VALID_CONFIG_CHANGE_CONTRACT } from './file-change-contract.js';

type Admission=ReturnType<PairedFileStream['plan']>;
type Result=ReturnType<PairedFileStream['settle']>;
export interface PairedStreamCheckpoint {
  version:'paired-journal.v1';
  cfg:StreamConfig;
  rows:{admission:Admission;result:Result}[];
  pending:Admission|null;
  model:ReturnType<PairedFileStream['snapshot']>;
}

/** Single-writer, bounded host journal. Persist must synchronously commit a
 * complete replacement or throw. On ambiguous failure only the same write
 * may be retried. Restore always replays trusted native domains, never the
 * reported labels. A missing journal is not proof of an unattempted action.
 */
export class PairedStreamJournal {
  private readonly model:PairedFileStream;
  private readonly cfg:StreamConfig;
  private readonly rows:PairedStreamCheckpoint['rows']=[];
  private pending:Admission|null=null;
  private dirty=false;
  private busy=false;

  constructor(cfg:StreamConfig, private readonly persist:(state:PairedStreamCheckpoint)=>void,
      saved?:PairedStreamCheckpoint, load?:(id:string)=>FileChangeDomain){
    this.cfg=structuredClone(cfg);
    this.model=new PairedFileStream(this.cfg);
    if(typeof persist!=='function')throw Error('missing durable paired stream writer');
    if(saved===undefined)return;
    const s=structuredClone(saved);
    if(!s||s.version!=='paired-journal.v1'||!equal(s.cfg,this.cfg)||!Array.isArray(s.rows)||
        s.rows.length>96||typeof load!=='function')throw Error('invalid paired stream checkpoint');
    for(const {admission,result} of s.rows){
      const expected=this.model.plan(admission.at);
      if(!equal(expected,admission))throw Error('changed paired admission in journal');
      const verified=this.model.settle(admission,load(expected.id));
      if(!equal(verified,result))throw Error('changed paired evidence in journal');
      this.rows.push({admission,result:verified});
    }
    if(s.pending!==null)this.pending=this.model.plan(s.pending.at);
    if(!equal(this.checkpoint(),s))throw Error('paired checkpoint disagrees with replay');
  }

  private checkpoint():PairedStreamCheckpoint{
    return structuredClone({version:'paired-journal.v1',cfg:this.cfg,rows:this.rows,
      pending:this.pending,model:this.model.snapshot()});
  }

  /** Diagnostics on this verified history only. No unobserved outcomes and
   * no extrapolation of the reference policy to a different future history.
   * One action is observed at most. Enumerate both possible labels of the
   * other action instead of substituting a prediction for the missing fact.
   */
  auditChanges(){
    if(this.cfg.rule!=='paired-switch.v1'||this.cfg.mode!=='blend')throw Error('expected the blend policy');
    if(this.busy||this.pending||this.dirty||this.rows.length!==96)throw Error('incomplete paired journal');
    let lower=0, upper=0, missing=0, mass=0, squares=0, largest=0;
    const events=[];
    for(const {admission:a,result:r} of this.rows){
      if(a.phase!=='eval'||a.enable)continue;
      const p=a.comparison;
      if(!p||r.attempts!==0)throw Error('unverified acquisition state');
      if(p.preferred===p.reference)continue;
      const ordered=[a.roles[p.reference],a.roles[1-p.reference]];
      const target=fileActionDistribution(ordered,ordered[0]).probabilities;
      const behavior=a.actionLaw.base;
      if(!ordered.every(k=>behavior[k]>0&&target[k]>0))throw Error('unknown or unsupported action probability');
      const chosen=a.roles.indexOf(a.ordered[0]);
      const seen=r.labels[chosen],other=r.labels[1-chosen];
      const diff=behavior[a.ordered[0]]-target[a.ordered[0]];
      const lo=diff*(Number(seen??false)-Number(other??true));
      const hi=diff*(Number(seen??true)-Number(other??false));
      const selected=r.labels.findIndex(y=>y!==null);
      const role=selected===-1?null:a.roles[selected];
      const weight=role===null?null:target[role]/behavior[role];
      if(weight===null)missing++;
      else{
        mass+=weight;
        squares+=weight*weight;
        largest=Math.max(largest,weight);
      }
      lower+=lo;
      upper+=hi;
      events.push({task:a.id,decisionId:r.decisionId,selected:role,weight,lower:lo,upper:hi});
    }
    const scale=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
    return {version:'paired-change-audit.v1',target:'blend-minus-anchor-on-changed-unpaid-windows',
      policyReturnIdentifiable:false,scope:'conditional-current-draw-on-logged-history',
      assumption:'fixed exogenous revisions, same costs and valid execution for either role',
      cases:events.length,missing,events,lower,upper,logicalNet:[lower*scale,upper*scale],
      weightSum:mass,squaredWeightSum:squares,maxWeight:largest,ess:squares?mass*mass/squares:0};
  }

  /** Evaluate a completed adaptive series without privileged labels. The
   * entire history must have been verified, including pre-action forecasts.
   * Counterfactual bounds concern just the current draw on this history.
   */
  auditRetention(){
    if(this.cfg.rule!=='paired-retention.v1'||this.cfg.mode!=='adapt')
      throw Error('expected adaptive retention');
    if(this.busy||this.pending||this.dirty||this.rows.length!==96)
      throw Error('incomplete paired journal');
    const scale=VALID_CONFIG_CHANGE_CONTRACT.benefit+VALID_CONFIG_CHANGE_CONTRACT.failedGoal;
    const losses=Array<number>(7).fill(0);
    const readings=[];
    let mixtureLoss=0,skipped=0;
    const windows=this.rows.slice(32);
    for(const {admission:a,result:r} of windows){
      const p=a.retention,step=r.retained;
      if(!p||!step||step.likelihoods.length!==losses.length)throw Error('missing retention evidence');
      if(!r.sources.length)skipped++;
      mixtureLoss-=Math.log(step.predictive);
      step.likelihoods.forEach((x,i)=>{losses[i]-=Math.log(x);});
      if(a.enable){
        const hits:Record<string,number>=a.predictedHits;
        const law:Record<string,number>=a.probabilities;
        const offered=a.candidates.reduce((s,k)=>s+law[k]*hits[k],0);
        // The host can choose a different order without buying. A native
        // redirect gain relative to the inspected role omits this difference.
        readings.push({task:a.id,action:r.decisionId,query:r.queryId,
          predictedIncrement:offered-hits.none,predictedNet:scale*(offered-hits.none)-a.price});
      }
    }
    function compare(target:'training'|'standard'){
      const events=[];
      let lower=0,upper=0,mass=0,squares=0,maxWeight=0,missing=0;
      for(const {admission:a,result:r} of windows){
        if(a.enable)continue;
        const p=a.retention!;
        const q=p.forecasts[p.kernels.indexOf('standard')];
        const j=target==='training'?p.reference:Number(q[1]>q[2]+1e-12);
        if(j===p.preferred)continue;
        const roles=[a.roles[j],a.roles[1-j]];
        const alt=fileActionDistribution(roles,roles[0]).probabilities;
        const actual=a.actionLaw.base;
        if(!roles.every(k=>actual[k]>0&&alt[k]>0))throw Error('unsupported retention action');
        const delta=alt[roles[0]]-actual[roles[0]];
        const x=r.labels[j],y=r.labels[1-j];
        const lo=delta*(Number(x??false)-Number(y??true));
        const hi=delta*(Number(x??true)-Number(y??false));
        lower+=lo;upper+=hi;
        const selected=r.labels.findIndex(v=>v!==null);
        const role=selected<0?null:a.roles[selected];
        const weight=role===null?null:alt[role]/actual[role];
        if(weight===null)missing++;
        else {
          mass+=weight;squares+=weight*weight;maxWeight=Math.max(maxWeight,weight);
        }
        events.push({task:a.id,decision:r.decisionId,selected:role,weight,lower:lo,upper:hi});
      }
      return {target,events,missing,hitBounds:[lower,upper],netBounds:[scale*lower,scale*upper],
        weightSum:mass,weightSquares:squares,maxWeight,ess:squares?mass*mass/squares:0};
    }
    return {version:'retention-audit.v1',policyReturnIdentifiable:false,
      scope:'target-minus-observed-order-on-current-uninspected-draw',
      assumption:'exogenous pair and equal verification costs on observed histories',
      mixtureLoss,losses,skipped,readings,training:compare('training'),standard:compare('standard')};
  }

  private flush(){
    if(!this.dirty)return;
    const result:unknown=this.persist(this.checkpoint());
    if(result!==undefined)throw Error('paired writer must commit synchronously and return void');
    this.dirty=false;
  }

  plan(at:number){
    if(this.busy)throw Error('paired stream busy');
    this.busy=true;
    try{
      if(this.dirty&&(!this.pending||this.pending.at!==at))throw Error('retry the pending journal write first');
      if(this.pending===null){
        this.pending=this.model.plan(at);
        this.dirty=true;
      }
      if(this.pending.at!==at)throw Error('previous paired admission still open');
      this.flush();
      return structuredClone(this.pending);
    }finally{this.busy=false;}
  }

  settle(admission:Admission,domain:FileChangeDomain){
    if(this.busy)throw Error('paired stream busy');
    this.busy=true;
    try{
      const prior=this.rows.find(r=>r.admission.id===admission.id);
      if(prior){
        if(!equal(admission,prior.admission))throw Error('reused paired task with different admission');
        if(!(domain instanceof FileChangeDomain))throw Error('expected a verified domain');
        const record=domain.records()[0];
        if(!record||record.operationId!==prior.result.operationId||record.decision.id!==prior.result.decisionId||
            record.information?.decision.id!==prior.result.queryId||record.priorDecision?.id!==prior.result.priorId)
          throw Error('reused paired task with different execution');
        if(this.dirty&&(prior!==this.rows.at(-1)||this.pending!==null))
          throw Error('retry the pending journal write first');
        this.flush();
        return structuredClone(prior.result);
      }
      if(this.dirty||!this.pending||!equal(admission,this.pending))throw Error('paired admission not persisted');
      const result=this.model.settle(this.pending,domain);
      this.rows.push({admission:this.pending,result});
      this.pending=null;
      this.dirty=true;
      this.flush();
      return structuredClone(result);
    }finally{this.busy=false;}
  }
}
