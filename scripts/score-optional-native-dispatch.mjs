// Independent evaluator for optional native dispatch. It imports no product
// scoring, learner, verifier or actor implementation.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {auditReleaseWeeks} from './lib/audit-release-week-index.mjs';

const digest=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const read=file=>JSON.parse(file.endsWith('.gz') ? gunzipSync(fs.readFileSync(file)) : fs.readFileSync(file));
const near=(actual,expected,tolerance=1e-9)=>assert.ok(Number.isFinite(actual)&&Number.isFinite(expected)&&Math.abs(actual-expected)<=tolerance,`${actual} differs from ${expected}`);
const rounded=value=>Number(value.toFixed(6));
const grid=2**48;
const scopesOf=protocol=>protocol.scopes;

function actionLaw(preferred,scopes,observed=false){
  const first=scopes[0];
  if (observed) return Object.fromEntries(scopes.map(scope => [scope, Number(scope === preferred)]));
  const threshold = Math.floor((preferred === first ? 19 : 1) * grid / 20);
  const p = threshold / grid;
  return {[first]:p,[scopes[1]]:1-p};
}

function verifyAction(receipt,stage,scopes,tape,observed=false){
  assert.deepEqual(receipt.candidates,scopes);
  const draw=receipt.context.actionRandomization;
  assert.equal(draw.method,'host-uniform-48.v1');
  assert.equal(draw.sourceId,'natural-file-action-tape.v1');
  assert.equal(draw.stage,stage);
  assert.equal(draw.numerator,tape[stage]);
  assert.ok(Number.isSafeInteger(draw.numerator)&&draw.numerator>=0&&draw.numerator<grid);
  const preferred=receipt.context.actionDistribution.preferred;
  assert.ok(scopes.includes(preferred));
  const law=actionLaw(preferred,scopes,observed);
  const version=observed?'observed-best-48.v1':'epsilon-uniform-48.v1';
  assert.equal(receipt.context.actionSampling,version);
  assert.deepEqual(receipt.behaviorProbabilities, law);
  assert.deepEqual(receipt.context.actionDistribution, {
    version, grid, preferred,
    thresholds: { [scopes[0]]: law[scopes[0]] * grid, [scopes[1]]: grid },
  });
  const chosen=draw.numerator<law[scopes[0]]*grid?scopes[0]:scopes[1];
  assert.equal(receipt.chosenModel,chosen);
  for(const scope of scopes)assert.ok(Number.isFinite(receipt.predictions[scope])&&receipt.predictions[scope]>=0&&receipt.predictions[scope]<=1);
}

function condition(prior,joint,scope,changed){
  const [first,second]=joint.scopes;
  const [zero,one,two,three]=joint.counts;
  const posterior={...prior,[scope]:Number(changed)};
  if(scope===first)posterior[second]=changed?(three+.5)/(two+three+1):(one+.5)/(zero+one+1);
  else posterior[first]=changed?(three+.5)/(one+three+1):(two+.5)/(zero+two+1);
  return posterior;
}

function increment(probability){return probability*12.5-.5-1;}
function executable(policy,probability){return policy==='execute'||(policy==='value'||policy==='observed-value')&&increment(probability)>0;}

function dispatchReceipt(policy,predictions,law,proposed){
  const probabilities={skip:0};
  for(const scope of Object.keys(predictions)){
    const execute=executable(policy,predictions[scope]);
    probabilities[`execute:${scope}`]=execute?law[scope]:0;
    if(!execute)probabilities.skip+=law[scope];
  }
  return {probabilities,selected:executable(policy,predictions[proposed])?`execute:${proposed}`:'skip'};
}

function evaluateDispatch(policy,predictions,law,labels,query){
  const anyChanged=labels.some(Boolean);
  const receipt=dispatchReceipt(policy,predictions,law,Object.keys(predictions).find(scope=>law[scope]>0));
  let expected=0;
  for(const scope of Object.keys(predictions)){
    const p=receipt.probabilities[`execute:${scope}`]??0;
    const success=Number(labels[scope==='root'?0:1]);
    expected+=p*(10*success-(.2+.1+1+.4+.5*(1-success)+.4*Number(query))-
      Number(!success&&anyChanged)*2);
  }
  expected+=receipt.probabilities.skip*(-(.2+.1+.4+.4*Number(query))-Number(anyChanged)*2);
  return {expected,receipt};
}

function expectedQuery(prior,joint,policy,information){
  const law=actionLaw(Object.keys(prior).reduce((a,b)=>prior[b]>prior[a]?b:a),joint.scopes);
  const evaluate=(predictions,actionLawValue)=>{
    let success=0,net=0;
    for(const scope of joint.scopes){
      if(!executable(policy,predictions[scope]))continue;
      const p=actionLawValue[scope];
      success+=p*predictions[scope];
      net+=p*increment(predictions[scope]);
    }
    return {success,net};
  };
  const without=evaluate(prior,law), exact={};
  const predictions={none:without.success},gains={none:0};
  for(const scope of joint.scopes){
    if(policy==='observed-value'){
      // Independently enumerate all four hidden states and score the action
      // that the policy may take after seeing only the purchased bit.
      let hitMass=0, utilityMass=0;
      const total=2*joint.counts.reduce((sum,value)=>sum+value,0)+4;
      for(const [cell,count] of joint.counts.entries()){
        const labels=[Boolean(cell&2),Boolean(cell&1)];
        const posterior=condition(prior,joint,scope,labels[joint.scopes.indexOf(scope)]);
        const best=joint.scopes.reduce((a,b)=>posterior[b]>posterior[a]?b:a);
        if(!executable(policy,posterior[best]))continue;
        const mass=2*count+1,hit=Number(labels[joint.scopes.indexOf(best)]);
        hitMass+=mass*hit;
        utilityMass+=mass*(125*hit-15);
      }
      predictions['inspect:'+scope]=hitMass/total;
      let gain=BigInt(utilityMass-4*total)*BigInt(grid);
      for(const [j,candidate] of joint.scopes.entries()){
        const bit=j===0?2:1;
        const unconditional=joint.counts.reduce((sum,count,cell)=>
          sum+(2*count+1)*((cell & bit)?110:-15),0);
        gain-=BigInt(Math.max(0,unconditional))*BigInt(law[candidate]*grid);
      }
      exact['inspect:'+scope]=gain;
      gains['inspect:'+scope]=Number(gain)/(10*total*grid);
      continue;
    }
    let success=0,net=0;
    for(const changed of [false,true]){
      const posterior=condition(prior,joint,scope,changed);
      const best=joint.scopes.reduce((a,b)=>posterior[b]>posterior[a]?b:a);
      const after=evaluate(posterior,actionLaw(best,joint.scopes));
      const probability=changed?prior[scope]:1-prior[scope];
      success+=probability*after.success;
      net+=probability*after.net;
    }
    predictions[`inspect:${scope}`]=success;
    gains[`inspect:${scope}`]=net-without.net-.4;
  }
  const best=joint.scopes.map(scope=>`inspect:${scope}`).reduce((a,b)=>gains[b]>gains[a]?b:a);
  const selected=information==='none'||information==='value'&&gains[best]<=0?'none':best;
  return {predictions,gains,selected,law,best,exact};
}

function expectedPredictions(history,scopes){
  history=history.slice(-32);
  const counts=[0,0,0,0];
  for(const item of history)counts[2*Number(item.bits[0])+Number(item.bits[1])]++;
  const n=history.length;
  return {counts,joint:{version:'joint-pair.v1',scopes,counts,windowIds:history.map(item=>item.id)},predictions:{
    [scopes[0]]:(counts[2]+counts[3]+1)/(n+2),
    [scopes[1]]:(counts[1]+counts[3]+1)/(n+2),
  }};
}

export function rowLabels(data){
  const bytes=Object.fromEntries(Object.entries(data.blobs).map(([id,raw])=>{
    const b=Buffer.from(raw,'base64');
    assert.equal(b.toString('base64'),raw);assert.ok(b.length<=65536);assert.equal(digest(b),id);
    return [id,b];
  }));
  return data.rows.slice(1).map((row,index)=>{
    const parent=data.rows[index];
    assert.equal(row.previousId,parent.id);
    const labels=row.blobs.map((blob,j)=>!bytes[blob].equals(bytes[parent.blobs[j]]));
    return {id:row.id,labels,blobs:row.blobs,priorBlobs:parent.blobs};
  });
}

function trajectoryName(panel,mode,information,dispatch){
  return [panel.id,mode,information,...(dispatch==='observed-value'||(dispatch==='execute'&&information==='none')?[dispatch]:[]),'joint-pair.v1'].join('-');
}

function pairedReference(rule, model, history, mode, q, rows, ordinal, records, pairDraw) {
  const slot=1+ordinal%2;
  const previous=slot===2?rows.at(-1):null;
  const alreadySpent=previous!==null && previous.query!==null;
  if(rule==='paired-random.v1'){
    const position={rule,slot,previousTask:previous?.id??null,alreadySpent,reservationValue:null};
    if(slot===2)return {...position,selected:alreadySpent?'none':q.best};
    assert.ok(Number.isSafeInteger(pairDraw) && pairDraw>=0 && pairDraw<grid);
    return {...position,randomRead:q.best,selected:pairDraw<grid/2?q.best:'none'};
  }
  if(rule.startsWith('paired-age-')){
    const [,letter,width,whenQuiet]=/^paired-age-([ab])([12])-(first|second)\.v1$/.exec(rule);
    const index=letter==='a'?0:1,lookback=Number(width);
    let cadence,selected=alreadySpent?'none':q.best;
    if(slot===1){
      // Earlier rows have independently verified bytes and timely verdicts.
      const past=rows.slice(-lookback);
      const quiet=past.length===lookback?past.every(row=>!row.labels[index]):null;
      const sources=records.slice(rows.length-past.length,rows.length).map(r=>r.prior.id);
      cadence={scope:model.joint.scopes[index],lookback,whenQuiet,sources,quiet};
      if(quiet!==null&&quiet!==(whenQuiet==='first'))selected='none';
    }
    return {rule,slot,previousTask:previous?.id??null,alreadySpent,reservationValue:null,...(cadence?{cadence}:{}),selected};
  }
  const net=q.exact[q.best];
  let buy, reservationValue=null;
  if(rule==='paired-first.v1'||rule==='paired-second.v1'){
    buy=slot===(rule==='paired-first.v1'?1:2);
  }else{
    assert.equal(rule,'paired-opportunity.v1');
    buy=net>0n;
    if(slot===1){
      let futureNet=0n, futureDen;
      const currentMass=2*model.joint.windowIds.length+4;
      for(let cell=0;cell<4;cell++){
        const bits=[Boolean(cell&2),Boolean(cell&1)];
        const nextHistory=mode==='full'||mode==='shuffled'
          ? [...history,{id:'counterfactual-window',bits:mode==='full'?bits:[bits[1],bits[0]]}]
          : mode==='reset'?[]:history;
        const next=expectedPredictions(nextHistory,model.joint.scopes);
        const offer=expectedQuery(next.predictions,next.joint,'observed-value','value');
        const best=offer.exact[offer.best];
        const denominator=BigInt(10*(2*next.joint.windowIds.length+4))*BigInt(grid);
        if(futureDen!==undefined)assert.equal(futureDen,denominator);
        futureDen=denominator;
        futureNet+=BigInt(2*model.counts[cell]+1)*(best>0n?best:0n);
      }
      reservationValue=Number(futureNet)/Number(BigInt(currentMass)*futureDen);
      buy=buy && net*futureDen>=futureNet*10n*BigInt(grid);
    }
  }
  return {rule,slot,previousTask:previous?.id??null,alreadySpent,reservationValue,selected:buy&&!alreadySpent?q.best:'none'};
}

export function scoreTrajectory(protocol,panel,labels,tape,trajectory,mode,information,dispatch,rule){
  const scopes=scopesOf(protocol),records=trajectory.records;
  assert.equal(trajectory.config.mode,mode);assert.equal(trajectory.config.information,information);
  assert.equal(trajectory.config.dispatchPolicy,dispatch);assert.equal(trajectory.config.byteChangeModel,'joint-pair.v1');
  const scarce=protocol.version==='scarce-native-dispatch.v1';
  const limit=scarce?protocol.informationBudget:panel.parents;
  assert.equal(trajectory.config.informationBudget,limit);
  assert.equal(trajectory.config.acquisitionRule,rule);
  assert.equal(records.length,labels.length);
  const tenant = 'release-weeks-' + digest(JSON.stringify([protocol.sourceKind, panel.paths]));
  assert.equal(trajectory.config.tenantId, tenant);
  const history=[];let spent=0;const rows=[];
  const seen = new Set();
  for(let i=0;i<labels.length;i++){
    const r=records[i],task=r.task,at=10000+i*3000;
    assert.deepEqual(task,{id:labels[i].id,phase:i<panel.train?'train':'eval',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000});
    assert.equal(r.entry,i%2?'prospective':'ordinary');
    const operation = kind => 'op1.' + digest(JSON.stringify([tenant, task.id, kind]));
    assert.equal(r.operation, operation('verify-window-v1'));
    assert.equal(r.queryOperation, operation('inspect-byte-change-v1'));
    for (const decision of [r.prior, r.query, r.action]) {
      assert.equal(decision.nodeId, task.id);
      assert.ok(typeof decision.id === 'string' && decision.id.length && !seen.has(decision.id));
      seen.add(decision.id);
      assert.ok(decision.policyVersion);
      assert.deepEqual(decision.budget,{tokens:0,cost:null,wallClockMs:task.deadlineAt-task.windowStart});
    }
    for (const attempt of [...r.queryAttempts, ...r.attempts]) {
      assert.match(attempt, /^attempt\./);
      assert.ok(!seen.has(attempt));
      seen.add(attempt);
    }
    assert.equal(r.prior.at, task.windowStart);
    assert.equal(r.query.at, task.windowStart);
    assert.equal(r.action.at, task.windowEnd);
    assert.deepEqual(r.prior.context.baselineDigests, Object.fromEntries(scopes.map((s,j) => [s, labels[i].priorBlobs[j]])));
    assert.deepEqual(r.query.context.priorPredictions, r.prior.predictions);
    assert.equal(r.query.context.parentDecisionId,r.prior.id);assert.equal(r.action.context.priorDecisionId,r.prior.id);
    assert.equal(r.action.context.informationDecisionId,r.query.id);
    verifyAction(r.prior,'prior',scopes,tape[task.id]);
    if(mode==='reset'&&i>=panel.train)history.length=0;
    const model=expectedPredictions(history,scopes);
    assert.equal(r.prior.context.actionDistribution.preferred,
      scopes.reduce((a,b) => model.predictions[b] > model.predictions[a] ? b : a));
    assert.equal(r.verifiedAt, task.windowEnd);
    assert.equal(r.restarted, i + 1 === panel.train || i + 1 === panel.parents || (scarce && i===panel.train));
    for(const scope of scopes){
      if(Math.abs(r.prior.predictions[scope]-model.predictions[scope])>1e-9)
        throw Error(JSON.stringify({mode,information,dispatch,index:i,scope,actual:r.prior.predictions[scope],expected:model.predictions[scope],counts:model.counts,history:history.map(item=>item.bits)}));
      near(r.prior.predictions[scope],model.predictions[scope]);
    }
    assert.deepEqual(r.prior.context.windowForecast.joint,model.joint);
    const effectiveDispatch=i<panel.train?'execute':dispatch;
    const effectiveInformation=i<panel.train?'none':information;
    const effectiveMode=i<panel.train?'full':mode;
    const entropy='epsilon-uniform-48.v1/action-entropy.natural-file-action-tape.v1';
    const randomizedTiming=rule==='paired-random.v1';
    const resources='query-budget.'+limit+(randomizedTiming?'/entropy.native-pair-timing.v1':'')+'/'+entropy;
    const filePolicy=['file-change.v1',effectiveMode,'optional-file-dispatch.v1',dispatch,...(rule?[rule]:[]),'joint-pair.v1','task-window.v1',resources].join('/');
    const queryPolicy=['file-byte-change-information.v1',effectiveInformation,'optional-file-dispatch.v1',effectiveDispatch,'joint-pair.v1',...(rule?[rule]:[]),resources].join('/');
    assert.equal(r.prior.policyVersion,filePolicy);
    assert.equal(r.action.policyVersion,filePolicy);
    assert.equal(r.query.policyVersion,queryPolicy);
    for(const decision of [r.prior,r.action]){
      assert.equal(decision.context.mode,effectiveMode);
      assert.equal(decision.context.dispatchPolicy,effectiveDispatch);
    }
    assert.equal(r.query.context.dispatchPolicy,effectiveDispatch);
    const q=expectedQuery(model.predictions,model.joint,effectiveDispatch,effectiveInformation);
    const allowance={version:'file-information-budget.v1',limit,spent,remaining:limit-spent};
    assert.ok(spent<=limit);
    assert.deepEqual(r.prior.context.informationAllowance,allowance);
    assert.deepEqual(r.query.context.informationAllowance,allowance);
    let allocation;
    if(spent===limit){
      q.predictions={none:q.predictions.none};
      q.gains={none:0};
      q.selected='none';
    }else if(rule&&task.phase==='eval'){
      allocation=pairedReference(rule,model,history,mode,q,rows,i-panel.train,records,tape[task.id].pair);
      q.selected=allocation.selected;
    }
    assert.deepEqual(r.query.context.pairedRead,allocation);
    if(effectiveDispatch==='observed-value'){
      assert.deepEqual(r.query.predictions,q.predictions);
      assert.deepEqual(r.query.context.predictedGain,q.gains);
    }else{
      for(const key of Object.keys(q.predictions))near(r.query.predictions[key],q.predictions[key]);
      for(const key of Object.keys(q.gains))near(r.query.context.predictedGain[key],q.gains[key]);
    }
    assert.deepEqual(r.query.candidates, Object.keys(q.predictions));
    assert.equal(r.query.chosenModel, q.selected);
    const assigned=allocation?.randomRead!==undefined;
    if(randomizedTiming)assert.deepEqual(r.query.context.randomization,assigned
      ?{method:'host-uniform-48.v1',sourceId:'native-pair-timing.v1',numerator:tape[task.id].pair}:undefined);
    assert.deepEqual(r.query.behaviorProbabilities, Object.fromEntries(r.query.candidates.map(key =>
      [key, assigned ? (key==='none'||key===q.best?0.5:0) : Number(key===q.selected)])));
    const inspected=r.query.chosenModel==='none'?null:r.query.chosenModel.slice('inspect:'.length);
    verifyAction(r.action,'action',scopes,tape[task.id], effectiveDispatch==='observed-value' && inspected!==null);
    assert.deepEqual(r.queryReads,inspected===null?[]:[inspected]);
    assert.equal(r.queryAttempts.length,Number(inspected!==null));
    if(inspected===null)assert.equal(r.queryArtifact,null);
    else {
      assert.equal(r.queryArtifact.taskId, task.id);
      assert.equal(r.queryArtifact.decisionId, r.query.id);
      assert.equal(r.queryArtifact.operationId, r.queryOperation);
      assert.equal(r.queryArtifact.digest, labels[i].blobs[scopes.indexOf(inspected)]);
      assert.equal(r.queryArtifact.scope,inspected);assert.equal(r.queryArtifact.at,task.windowEnd);
      assert.equal(r.queryArtifact.qualifies,labels[i].labels[scopes.indexOf(inspected)]);
      assert.equal(r.queryArtifact.digest,digest(Buffer.from(r.queryArtifact.bytes,'base64')));
    }
    let posterior={...model.predictions};
    if(inspected!==null){
      posterior=condition(model.predictions,model.joint,inspected,labels[i].labels[scopes.indexOf(inspected)]);
      spent++;
    }
    for(const scope of scopes)near(r.action.predictions[scope],posterior[scope]);
    const preferred=scopes.reduce((a,b)=>posterior[b]>posterior[a]?b:a);
    assert.equal(r.action.context.actionDistribution.preferred,preferred);
    const actualDispatch=dispatchReceipt(effectiveDispatch,posterior,r.action.behaviorProbabilities,r.action.chosenModel);
    const receipt=r.action.context.dispatch;
    assert.equal(receipt.policy,effectiveDispatch);assert.equal(receipt.selected,actualDispatch.selected);
    assert.deepEqual(receipt.probabilities,actualDispatch.probabilities);
    const labelsBits=labels[i].labels;
    const actual=actualDispatch.selected==='skip'?null:actualDispatch.selected.slice('execute:'.length);
    if(actual===null){
      assert.equal(r.dispatchSkipped,true);assert.deepEqual(r.actionReads,[]);assert.deepEqual(r.verificationReads,scopes);
      assert.equal(r.artifact,null);assert.deepEqual(r.attempts,[]);assert.equal(r.observedGoal,null);
    }else{
      assert.equal(r.dispatchSkipped,false);assert.deepEqual(r.actionReads,[actual]);assert.deepEqual(r.verificationReads,scopes);
      assert.equal(r.attempts.length,1);assert.equal(r.observedGoal,labelsBits[scopes.indexOf(actual)]);
      assert.deepEqual(r.artifact, {
        version: 'file-change.v1', taskId: task.id, decisionId: r.action.id,
        operationId: r.operation, scope: actual, digest: labels[i].blobs[scopes.indexOf(actual)],
      });
    }
    const anyChanged=labelsBits.some(Boolean),queryCost=.4*Number(inspected!==null);
    const actualNet=actual===null?-(.2+.1+.4+queryCost)-Number(anyChanged)*2:
      10*Number(labelsBits[scopes.indexOf(actual)])-(.2+.1+1+.4+.5*Number(!labelsBits[scopes.indexOf(actual)])+queryCost)-Number(!labelsBits[scopes.indexOf(actual)]&&anyChanged)*2;
    assert.equal(r.opportunityLoss, anyChanged && (actual === null || !labelsBits[scopes.indexOf(actual)]) ? 2 : 0);
    near(r.reportedNet,actualNet);
    const expected=evaluateDispatch(effectiveDispatch,posterior,r.action.behaviorProbabilities,labelsBits,inspected!==null).expected;
    const squaredLoss = receipt => scopes.reduce((loss, scope, j) =>
      loss + (receipt.predictions[scope] - Number(labelsBits[j])) ** 2, 0) / scopes.length;
    const uninspected = inspected === null ? null : scopes.find(scope => scope !== inspected);
    const lossOnOther = receipt => uninspected === null ? null
      : (receipt.predictions[uninspected] - Number(labelsBits[scopes.indexOf(uninspected)])) ** 2;
    rows.push({id:task.id,phase:task.phase,decisionId:r.query.id,uninspectedPriorBrier:lossOnOther(r.prior),
      uninspectedActionBrier:lossOnOther(r.action),labels:labelsBits,priorBrier:squaredLoss(r.prior),actionBrier:squaredLoss(r.action),actual,success:actual===null?0:Number(labelsBits[scopes.indexOf(actual)]),query:inspected,actualNet,expectedNet:expected});
    if(i<panel.train||!['frozen','static'].includes(mode)){
      const bits=task.phase==='eval'&&mode==='shuffled'?[labelsBits[1],labelsBits[0]]:labelsBits;
      history.push({id:r.prior.id+'/window',bits});
    }
  }
  const evalRows=rows.slice(panel.train),sum=key=>evalRows.reduce((total,row)=>total+row[key],0);
  const inspectedRows = evalRows.filter(row => row.query !== null);
  const onOther = key => inspectedRows.length ? inspectedRows.reduce((total,row) => total + row[key], 0) / inspectedRows.length : null;
  return {name:`${mode}/${information}/${dispatch}`,tasks:evalRows.length,
    uninspectedForecast:{n:inspectedRows.length,priorBrier:onOther('uninspectedPriorBrier'),actionBrier:onOther('uninspectedActionBrier')},priorBrier:sum('priorBrier')/evalRows.length,actionBrier:sum('actionBrier')/evalRows.length,goals:evalRows.reduce((n,row)=>n+row.success,0),queries:evalRows.filter(row=>row.query!==null).length,net:rounded(sum('actualNet')),integratedNet:rounded(sum('expectedNet')),rows:evalRows,trainQueries:spent-evalRows.filter(row=>row.query!==null).length,cpuMs:trajectory.resources.cpuMs,wallMs:rounded(trajectory.resources.wallMs)};
}

// Select once using only training outcomes. The deterministic comparator sees
// the first scope only after paying for it. Ties retain protocol order.
function scoreFixedRules(labels, trainCount) {
  const training = labels.slice(0, trainCount);
  const holdout = labels.slice(trainCount);
  const firstUnchanged = training.filter(row => !row.labels[0]);
  const secondChanges = firstUnchanged.filter(row => row.labels[1]).length;
  const conditional = (secondChanges + 0.5) / (firstUnchanged.length + 1);
  const trySecond = increment(conditional) > 0;
  function totals(rows) {
    const nets = {skip: 0, root: 0, secondary: 0, inspectRoot: 0};
    for (const {labels: bits} of rows) {
      for (const rule of Object.keys(nets)) {
        const query = rule === 'inspectRoot';
        let choice = null;
        if (rule === 'root' || (query && bits[0])) choice = 0;
        if (rule === 'secondary' || (query && !bits[0] && trySecond)) choice = 1;
        const execute = choice !== null, hit = execute && bits[choice];
        // Integer tenths of a work credit.
        nets[rule] += 100 * Number(hit) - 7 - 4 * Number(query) - 10 * Number(execute)
          - 5 * Number(execute && !hit) - 20 * Number(bits.some(Boolean) && !hit);
      }
    }
    return Object.fromEntries(Object.entries(nets).map(([key, tenths]) => [key, tenths / 10]));
  }
  const trainingNets = totals(training);
  const rule = Object.keys(trainingNets).reduce((a, b) => trainingNets[b] > trainingNets[a] ? b : a);
  const fixed = totals(holdout);
  return { fixed, selected: { rule, trainingNets, secondaryGivenRootUnchanged: conditional, trySecond, holdoutNet: fixed[rule] } };
}

// Only the acquisition decision is intervened on. Each row points to the
// original joint state and propensity vector in the archived trajectory.
export function assessNoQuerySupport(records,behaviorKey) {
  const rows = records.filter(r => r.task.phase === 'eval').map(({task, prior, query}) => {
    const behavior = query.behaviorProbabilities;
    const weight = query.chosenModel === 'none' ? 1 / behavior.none : 0;
    return { taskId: task.id, decisionId: query.id, contextId: prior.id, chosen: query.chosenModel,
      loggedNoQueryProbability: behavior.none, supported: behavior.none > 0, weight };
  });
  const sum = rows.reduce((n, r) => n + r.weight, 0);
  const squared = rows.reduce((n, r) => n + r.weight ** 2, 0);
  const missing = rows.filter(r => !r.supported).length;
  return { target: 'never query', behavior: behaviorKey, rows, supportGaps: missing,
    effectiveSampleSize: squared ? sum ** 2 / squared : 0, weightSum: sum,
    maxWeight: Math.max(...rows.map(r => r.weight)),
    // Net credits in one unqueried task: wrong dispatch with a missed change
    // at the lower endpoint, a verified successful dispatch at the upper.
    oneTaskNoQueryNetBounds: [-4.2, 8.3], trajectoryValue: null,
    reason: missing ? 'unsupported-query-action' : 'longitudinal-policy-not-evaluated' };
}

export function scoreOptional(protocol,data,tape,trajectories,catalog,referenceTape){
  assert.ok(['optional-native-dispatch.v1','observed-native-dispatch.v1'].includes(protocol.version));
  const observedProtocol=protocol.version==='observed-native-dispatch.v1';
  const activeKey=observedProtocol?'full/value/observed-value':'full/value/value';
  const panel=protocol.panels.find(item=>item.id===data.panel);assert.ok(panel);assert.equal(data.kind,protocol.sourceKind);
  auditReleaseWeeks(panel,data,catalog);
  const labels=rowLabels(data),scopes=protocol.scopes;
  assert.equal(labels.length,panel.parents);assert.equal(trajectories.length,protocol.arms.length);
  const summaries={};
  for(const [index,arm] of protocol.arms.entries()){
    const [mode,information,dispatch]=arm;
    const expectedName=trajectoryName(panel,mode,information,dispatch);
    const trajectory=trajectories[index];
    assert.equal(trajectory.config.mode,mode);assert.equal(trajectory.config.information,information);assert.equal(trajectory.config.dispatchPolicy,dispatch);
    summaries[`${mode}/${information}/${dispatch}`]=scoreTrajectory(protocol,panel,labels,tape,trajectory,mode,information,dispatch);
    assert.equal(expectedName,trajectory.__name??expectedName);
  }
  const active=summaries[activeKey];
  const comparison=Object.fromEntries(Object.entries(summaries).filter(([key])=>key!==activeKey).map(([key,value])=>[key,{realizedDifference:rounded(active.net-value.net),integratedDifference:rounded(active.integratedNet-value.integratedNet)}]));
  const {fixed, selected} = scoreFixedRules(labels, panel.train);
  const trainingSelectedFixed = { ...selected,
    realizedDifference: rounded(active.net - selected.holdoutNet),
    integratedDifference: rounded(active.integratedNet - selected.holdoutNet),
  };
  const pattern={neither:0,rootOnly:0,secondaryOnly:0,both:0};
  for(const row of labels.slice(panel.train)){const key=row.labels[0]?(row.labels[1]?'both':'rootOnly'):(row.labels[1]?'secondaryOnly':'neither');pattern[key]++;}
  const tapeStatus = referenceTape === undefined ? 'unverified'
    : labels.every(({id}) => referenceTape[id]?.prior === tape[id].prior && referenceTape[id]?.action === tape[id].action)
      ? 'matches-protocol-directory' : 'different-run-tape';
  const gatePassed=tapeStatus==='matches-protocol-directory'&&Object.values(comparison).every(value=>value.realizedDifference>0&&value.integratedDifference>0)&&trainingSelectedFixed.realizedDifference>0&&trainingSelectedFixed.integratedDifference>0;
  const activeIndex = protocol.arms.findIndex(arm => arm.join('/') === activeKey);
  const noQuerySupport = assessNoQuerySupport(trajectories[activeIndex].records,activeKey);
  return {panel:data.panel,train:panel.train,holdout:labels.length-panel.train,patterns:pattern,noQuerySupport,summaries,comparison,fixed,trainingSelectedFixed,tapeStatus,gatePassed,selection:{active:activeKey,gate:protocol.gate},independentScorer:{version:observedProtocol?'optional-native-dispatch.scorer.v3':'optional-native-dispatch.scorer.v2',rawBytes:true,recomputedNet:true,recomputedIntegratedNet:true},failureCases:Object.entries(comparison).filter(([,value])=>value.realizedDifference<=0||value.integratedDifference<=0).map(([key,value])=>({arm:key,...value}))};
}

if(process.argv[1]&&import.meta.url===(await import('node:url')).pathToFileURL(path.resolve(process.argv[1])).href){
  const [protocolFile,dataFile,dir,out]=process.argv.slice(2);const protocol=read(protocolFile),data=read(dataFile);
  const tape=read(path.join(dir,data.panel+'-tape.json'));
  const trajectories=protocol.arms.map(([mode,information,dispatch])=>{
    const file=path.join(dir,trajectoryName({id:data.panel},mode,information,dispatch)+'.json.gz');
    const value=JSON.parse(gunzipSync(fs.readFileSync(file)));value.__name=path.basename(file,'.json.gz');return value;
  });
  const catalog=data.kind==='npm-release-weeks.v1'?read(path.join(path.dirname(dataFile), dataFile.endsWith('.gz') ? 'release-catalog.json.gz' : 'release-catalog.json')):undefined;
  const referenceTape = read(path.join(path.dirname(protocolFile), data.panel + '-tape.json'));
  const result=scoreOptional(protocol,data,tape,trajectories,catalog,referenceTape);fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({panel:result.panel,gatePassed:result.gatePassed,arms:Object.fromEntries(Object.entries(result.summaries).map(([key,value])=>[key,[value.goals,value.queries,value.net,value.integratedNet]]))}));
}
