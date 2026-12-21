import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {CounterfactualDecisionLedger} from '../../../../src/runtime/counterfactual-decision-ledger.ts';
import {OperationLedger,operationBinding} from '../../../../src/runtime/operation-ledger.ts';

// The controller sends the next public event. Consumer bytes are delivered
// only after the decision to read has crossed the process boundary.
const facts=new Map(), weeks=[];
let arm,tenant,provider,ref,week,now,train,limit,pending,phase,spent,offers;
const ledger=new CounterfactualDecisionLedger({clock:()=>now,deliveryEnabled:false});
const operations=new OperationLedger({now:()=>now});
const started=process.cpuUsage(),wall=performance.now();
const methods=['adaptive','frozen','reset','shuffled'];
const key=()=>JSON.stringify([tenant,ref.name,ref.version,ref.digest,ref.integrity,provider]);
const perOffer=()=>phase==='eval' && arm==='per-offer';

function predict(){
  if(!methods.includes(arm))return null;
  let history=weeks;
  if(phase==='eval'){
    if(arm==='frozen')history=weeks.slice(0,train);
    if(arm==='reset')history=[];
    if(arm==='shuffled'){
      history=[...weeks];
      for(let i=train;i+4<=weeks.length;i+=4)history.splice(i,4,...weeks.slice(i,i+4).reverse());
    }
  }
  let yes=1,total=2;
  for(const [i,entry] of history.slice(-8).reverse().entries()){
    const weight=.75**i;
    total+=weight;
    if(entry.any)yes+=weight;
  }
  return yes/total;
}

function capture(id,stage,choice,candidates,context,probability=null){
  return ledger.capture({nodeId:id,taskType:'dependency-'+stage,chosenModel:choice,candidates,
    policyVersion:'declared-release-review.v1/'+arm,context:{phase,consumer:ref,provider,...context},
    predictions:Object.fromEntries(candidates.map(k=>[k,probability])),
    behaviorProbabilities:Object.fromEntries(candidates.map(k=>[k,Number(k===choice)])),
    budget:{tokens:0,cost:limit-spent,wallClockMs:null}});
}

function parseRange(range){
  // This adapter supports only full caret bounds with positive major.
  const match=typeof range==='string' && /^\^([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(range);
  return match ? match.slice(1).map(BigInt) : null;
}
function answer(fact,version){
  const min=parseRange(fact.range);
  if(!min)return null;
  const [a,b,c]=version.split('.').map(BigInt);
  return a===min[0] && (b>min[1] || b===min[1] && c>=min[2]);
}
function startRead(decision,version){
  const lease=operations.begin({tenantId:tenant,instanceId:decision.nodeId,occurrence:'manifest-read'},
    operationBinding('read-declared-range',{consumer:ref,provider}));
  pending={decisionId:decision.id,lease,version};
  spent++;
  return {decision,lease};
}
function certify(decisionId,version,fact){
  const verdict=fact?answer(fact,version):null;
  if(verdict===null)return {answer:null,artifact:null};
  const goal={schema:'declared-range-answer.v1',tenant,consumer:ref,provider,version,decisionId,
    source:fact.source,operation:fact.operation,attempt:fact.attempt,verdict};
  const path='goals/'+decisionId+'.json';
  writeFileSync(path,JSON.stringify(goal),{flag:'wx'});
  return {answer:verdict,artifact:path};
}
function handle(m){
  if(m.stage==='open'){
    ({arm,tenant,provider,train,limit}=m);
    return {opened:true};
  }
  if(m.stage==='bytes'){
    assert.ok(pending);
    assert.equal(m.decisionId,pending.decisionId);
    const bytes=Buffer.from(m.base64,'base64');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.digest);
    const manifest=JSON.parse(bytes);
    assert.equal(manifest.name,ref.name);assert.equal(manifest.version,ref.version);
    const range=manifest.dependencies?.[provider]??null;
    const {decisionId,lease,version}=pending;
    operations.finish(lease.operationId,lease.attemptId,'tool-completed',ref.digest);
    const fact={range,source:decisionId,operation:lease.operationId,attempt:lease.attemptId,at:now};
    if(!perOffer())facts.set(key(),fact);
    pending=undefined;
    return {fact,...(version?certify(decisionId,version,fact):{})};
  }
  assert.equal(pending,undefined);
  if(m.stage==='start'){
    ({ref,week,phase}=m);now=m.at;offers=0;
    if(weeks.length===0||weeks.length===train){spent=0;if(perOffer())facts.clear();}
    const hit=facts.get(key()),p=predict();
    const buy=phase==='eval' && !hit && spent<limit && (arm==='prefetch'||p!==null&&p>.5);
    const candidates=hit||spent===limit?['wait']:['read','wait'];
    const d=capture(week+'/advance','advance',buy?'read':'wait',candidates,{
      source:hit?.source??null,target:'at-least-one-eligible-offer-before-week-end',through:m.through,
    },p);
    return buy?startRead(d,null):{decision:d};
  }
  if(m.stage==='offer'){
    now=m.at;offers++;
    const fact=facts.get(key());
    const choice=fact?'reuse':spent===limit?'missing':'read';
    const d=capture(week+'/'+m.version,'offer',choice,[choice],{
      offer:m.version,source:fact?.source??null,target:'manifest-declares-offer-compatible',
    });
    return choice==='read'?startRead(d,m.version):{decision:d,fact:fact??null,...certify(d.id,m.version,fact)};
  }
  if(m.stage==='end'){
    now=m.at;
    weeks.push({week,any:offers>0});
    return {offers};
  }
  if(m.stage==='close'){
    const elapsed=process.cpuUsage(started);
    return {operations:operations.snapshot(),cpuMs:(elapsed.user+elapsed.system)/1000,wallMs:performance.now()-wall};
  }
  throw Error('unexpected input stage');
}
process.on('message',m=>{
  try{
    const out=handle(m);
    process.send(out,()=>{if(m.stage==='close')process.disconnect();});
  }catch(err){process.send({error:err.message},()=>process.exit(1));}
});
