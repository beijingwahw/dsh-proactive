import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {CounterfactualDecisionLedger} from '../../src/runtime/counterfactual-decision-ledger.ts';
import {OperationLedger,operationBinding} from '../../src/runtime/operation-ledger.ts';
import {planRevisionRead} from '../../src/runtime/revision-read-planner.ts';

// A worker handles exactly one arm and tenant. Policy implementations receive
// only completed public windows and the decision-time state, never unread bytes.
export function startDeclaredReview({policyVersion='revision-lifetime.v1', worldPolicyForArm}={}) {
  const cache=new Map(), learning=[], weeks=[];
  let settings, current, now, spent, pending, worldPolicy;
  const decisions=new CounterfactualDecisionLedger({clock:()=>now,deliveryEnabled:false});
  const operations=new OperationLedger({now:()=>now});
  const startWall=performance.now();
  const immutable=ref=>JSON.stringify([settings.tenant,settings.provider,ref.name,ref.version,ref.integrity,ref.digest]);
  const perOffer=()=>settings.arm==='per-offer'&&current.index>=settings.train;
  function projection(){
    let sample=learning;
    if(current.index>=settings.train){
      if(settings.arm==='reset')sample=[];
      if(settings.arm==='frozen')sample=sample.filter(r=>r.index<settings.train);
      if(settings.arm==='shuffled'){
        sample=learning.map(row=>({...row}));
        const first=sample.findIndex(r=>r.index>=settings.train);
        if(first>=0)for(let k=first;k+3<sample.length;k+=4){
          for(let i=0;i<4;i++)sample[k+i].outcome=learning[k+3-i].outcome;
        }
      }
    }
    return planRevisionRead(sample,current.age,current.horizon,settings.cost,settings.premium);
  }
  function forecast(){
    if(worldPolicy)return worldPolicy.forecast({arm:settings.arm,index:current.index,train:settings.train,
      at:now,horizon:current.horizon,previousDemand:weeks.at(-1)??null,readCost:settings.cost,waitPremium:settings.premium});

    if(['lifetime','reset','frozen','shuffled'].includes(settings.arm))return projection();
    if(settings.arm==='weekly'){
      let pos=1,mass=2;
      for(const [i,y] of weeks.slice(-8).reverse().entries()){
        const weight=.75**i;pos+=weight*Number(y);mass+=weight;
      }
      const oneWeek=pos/mass;
      return {oneWeek,demandWithin:null,waitCost:null,readCost:settings.cost,wantRead:oneWeek>.5};
    }
    return null;
  }
  function verdict(range,version){
    const m=/^([\^~]?)(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(range??'');
    if(!m)return null;
    const low=m.slice(2).map(BigInt),v=version.split('.').map(BigInt);
    const order=v.findIndex((x,i)=>x!==low[i]);
    if(order===-1)return true;
    if(!m[1]||v[order]<low[order])return false;
    if(m[1]==='~')return order===2;
    const pivot=low.findIndex(x=>x>0n);
    return order>(pivot===-1?2:pivot);
  }
  function receipt(stage,suffix,choices,chosen,extra,probability=null){
    return decisions.capture({nodeId:current.week+'/'+suffix,taskType:'revision-'+stage,chosenModel:chosen,candidates:choices,
      policyVersion:policyVersion+'/'+settings.arm,
      context:{tenant:settings.tenant,provider:settings.provider,ref:current.ref,index:current.index,age:current.age,...extra},
      predictions:Object.fromEntries(choices.map(c=>[c,probability])),
      behaviorProbabilities:Object.fromEntries(choices.map(c=>[c,Number(c===chosen)])),
      budget:{tokens:0,cost:settings.limit-spent,wallClockMs:null}});
  }
  function acquire(decision,version=null){
    const lease=operations.begin({tenantId:settings.tenant,instanceId:decision.nodeId,occurrence:'manifest-read'},
      operationBinding('read-declared-range',{consumer:current.ref,provider:settings.provider}));
    pending={decision,lease,version};
    spent++;
    return {decision,lease};
  }
  function answer(decision,fact,version){
    const allowed=fact?verdict(fact.range,version):null;
    if(allowed===null)return {goal:null};
    const goal={schema:'revision-verdict.v1',tenant:settings.tenant,ref:current.ref,provider:settings.provider,
      version,decision:decision.id,source:fact.source,operation:fact.operation,attempt:fact.attempt,allowed};
    writeFileSync('goals/'+decision.id+'.json',JSON.stringify(goal),{flag:'wx'});
    return {goal:decision.id};
  }
  function handle(m){
    if(m.stage==='open'){assert.ok(!settings);settings=m;worldPolicy=worldPolicyForArm?.(m.arm);return {};}
    assert.ok(settings);
    if(m.stage==='bytes'){
      assert.equal(m.decisionId,pending?.decision.id);
      const {decision,lease,version}=pending;
      const bytes=Buffer.from(m.base64,'base64');
      assert.equal(createHash('sha256').update(bytes).digest('hex'),current.ref.digest);
      const parsed=JSON.parse(bytes);
      assert.equal(parsed.name,current.ref.name);assert.equal(parsed.version,current.ref.version);
      const fact={range:parsed.dependencies?.[settings.provider]??null,source:decision.id,operation:lease.operationId,
        attempt:lease.attemptId,at:now};
      operations.finish(lease.operationId,lease.attemptId,'tool-completed',current.ref.digest);
      if(!perOffer())cache.set(immutable(current.ref),fact);
      pending=null;
      return {fact,...(version?answer(decision,fact,version):{})};
    }
    assert.ok(!pending);
    if(m.stage==='start'){
      const previous=current;
      assert.equal(m.index,previous?previous.index+1:0);
      const same=previous&&immutable(previous.ref)===immutable(m.ref);
      if(previous){
        if(previous.atRisk&&worldPolicy)worldPolicy.observe({id:previous.decisionId,week:previous.index,
          start:previous.at,end:m.at,previousDemand:weeks.at(-1)??null,demand:previous.any,replaced:!same});
        weeks.push(previous.any);
        if(previous.atRisk)learning.push({index:previous.index,age:previous.age,
          outcome:previous.any?'demand':same?'survived':'replaced'});
      }
      now=m.at;
      current={...m,age:same?previous.age+1:0,any:false,atRisk:same?previous.atRisk&&!previous.any:true,
        horizon:Math.min(settings.horizon,settings.total-m.index)};
      if(m.index===0||m.index===settings.train){spent=0;if(perOffer())cache.clear();}
      const hit=cache.get(immutable(m.ref)),p=forecast();
      const available=!hit&&spent<settings.limit;
      const buy=m.index>=settings.train&&available&&(settings.arm==='prefetch'||p?.wantRead===true);
      const decision=receipt('advance','advance',available?['read','wait']:['wait'],buy?'read':'wait',
        {atRisk:current.atRisk,horizon:current.horizon,priorRead:hit?.source??null,forecast:p,
          target:settings.arm==='weekly'?'offer-this-week':p?'offer-before-replacement-within-horizon':null},
        p?.demandWithin??p?.oneWeek??null);
      current.decisionId=decision.id;
      return buy?acquire(decision):{decision};
    }
    if(m.stage==='offer'){
      now=m.at;current.any=true;
      const fact=cache.get(immutable(current.ref)),action=fact?'reuse':spent<settings.limit?'read':'missing';
      const decision=receipt('offer',m.version,[action],action,{version:m.version,priorRead:fact?.source??null});
      return action==='read'?acquire(decision,m.version):{decision,fact:fact??null,...answer(decision,fact,m.version)};
    }
    if(m.stage==='close'){
      const cpu=process.cpuUsage();
      return {operations:operations.snapshot(),...(worldPolicy?{modelUpdates:worldPolicy.modelUpdates}:{}),cpuMs:(cpu.user+cpu.system)/1000,wallMs:performance.now()-startWall};
    }
    throw Error('unrecognized protocol stage');
  }
  process.on('message',m=>{
    try{const result=handle(m);process.send(result,()=>{if(m.stage==='close')process.disconnect();});}
    catch(err){process.send({error:err.message},()=>process.exit(1));}
  });
}
