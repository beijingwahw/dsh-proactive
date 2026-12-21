// Independent evaluator. Imports no actor, world model, goal verifier or scoring code from the product.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {auditReleaseWeeks} from './lib/audit-release-week-index.mjs';

const digest = (bytes,alg='sha256')=>createHash(alg).update(bytes).digest('hex');
const read = file=>JSON.parse(fs.readFileSync(file));
const near = (x,y)=>assert.ok(Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<1e-10,`${x} differs from ${y}`);
const rounded = x=>Number(x.toFixed(6));

function verifyAction(d,stage,scopes,tape){
  assert.deepEqual(d.candidates,scopes);
  assert.ok(d.policyVersion);
  const draw=d.context.actionRandomization;
  assert.equal(draw.method,'host-uniform-48.v1');
  assert.equal(draw.sourceId,'natural-file-action-tape.v1');
  assert.equal(draw.stage,stage);
  assert.equal(draw.numerator,tape[stage]);
  const grid=2**48;
  assert.ok(Number.isSafeInteger(draw.numerator)&&draw.numerator>=0&&draw.numerator<grid);
  const [first,second]=scopes;
  const preferred=d.context.actionDistribution.preferred;
  assert.ok(scopes.includes(preferred));
  const end=Number((BigInt(grid)*BigInt(preferred===first?19:1))/20n);
  assert.deepEqual(d.behaviorProbabilities,{[first]:end/grid,[second]:1-end/grid});
  assert.equal(d.chosenModel,draw.numerator<end?first:second);
  for(const s of scopes)assert.ok(Number.isFinite(d.predictions[s])&&d.predictions[s]>=0&&d.predictions[s]<=1);
}

// Reconstruct the entire finite policy class using archived bytes and original
// action receipts. Deliberately independent of the runtime's integer payoff sum.
function auditReturnSelection(rows,records,index,scopes,mode,selection){
  const contextAt=k=>k===0?'unavailable':rows[k-1].labels.some(Boolean)?'active':'quiet';
  const context=contextAt(index);
  assert.equal(selection.version,'verified-excess-return.v1');
  assert.equal(selection.context,context);
  assert.equal(selection.source,index?records[index-1].action.id:null);
  let eligible=Array.from({length:index},(_,k)=>k);
  if(mode==='reset')eligible=[];
  if(mode==='frozen'||mode==='static')eligible=eligible.filter(k=>records[k].task.phase==='train');
  eligible=eligible.slice(-32);
  assert.deepEqual(selection.sources,eligible.map(k=>({decisionId:records[k].action.id,
    priorId:records[k].prior.id,operationId:records[k].operation})));
  assert.deepEqual(selection.missing,[]);
  const permutation=[...eligible];
  if(mode==='shuffled'){
    const keys=eligible.map((k,i)=>[k,digest(JSON.stringify(['return-shuffle.v1',records[index].prior.at,i]))]);
    permutation.splice(0,permutation.length,...keys.sort((a,b)=>a[1].localeCompare(b[1])).map(([k])=>k));
  }
  const fires=(r,c)=>r==='always'||(r==='after-active'&&c==='active')||(r==='after-quiet'&&c==='quiet');
  const totals={never:0,'after-quiet':0,'after-active':0,always:0};
  for(const [i,k] of eligible.entries()){
    const bits=rows[permutation[i]].labels.map(Number),law=records[k].prior.behaviorProbabilities;
    const first=Number((2n**48n)*BigInt(bits[0]?19:1)/20n)/2**48;
    const actual=bits.reduce((s,x,j)=>s+x*law[scopes[j]],0);
    const difference=10.5*(bits[0]*first+bits[1]*(1-first)-actual)-.4;
    for(const rule of Object.keys(totals))if(fires(rule,contextAt(k)))totals[rule]+=difference;
  }
  assert.equal(selection.status,eligible.length?'scored':'empty-window');
  if(eligible.length){
    assert.deepEqual(Object.keys(selection.net),Object.keys(totals));
    for(const [rule,sum] of Object.entries(totals))near(selection.net[rule],sum);
  }else assert.equal(selection.net,null);
  const winner=Object.keys(totals).reduce((a,b)=>totals[b]>totals[a]+1e-10?b:a);
  assert.equal(selection.winner,winner);
  assert.equal(selection.selected,fires(winner,context)?'inspect:'+scopes[0]:'none');
  assert.equal(records[index].query.chosenModel,selection.selected);
}

export function scoreNatural(protocol,data,tape,trajectories,model,catalog){
  if(model!==undefined)assert.ok(['joint-pair.v1','lagged-pair.v1'].includes(model)&&protocol.models.includes(model));
  const panel=protocol.panels.find(p=>p.id===data.panel),scopes=protocol.scopes;
  assert.equal(data.kind,protocol.sourceKind);
  const calendar=data.kind==='npm-release-weeks.v1';
  if(calendar)auditReleaseWeeks(panel,data,catalog);
  const rowId=row=>calendar?row.id:row.commit;
  assert.equal(panel.tip,rowId(data.rows.at(-1)));
  assert.deepEqual(panel.paths,data.paths);
  assert.equal(data.rows.length,panel.parents+1);
  const bytes=Object.fromEntries(Object.entries(data.blobs).map(([oid,raw])=>{
    const b=Buffer.from(raw,'base64');
    assert.equal(b.toString('base64'),raw); assert.ok(b.length<=65536);
    assert.equal(calendar?digest(b):digest(Buffer.concat([Buffer.from('blob '+b.length+'\0'),b]),'sha1'),oid);
    return [oid,b];
  }));
  const rows=data.rows.slice(1).map((row,i)=>{
    const parent=data.rows[i]; assert.equal(calendar?row.previousId:row.firstParent,rowId(parent));
    assert.ok(row.blobs.length===scopes.length&&parent.blobs.length===scopes.length);
    const old=parent.blobs.map(id=>bytes[id]),current=row.blobs.map(id=>bytes[id]);
    return {id:rowId(row),old,current,labels:current.map((b,j)=>!b.equals(old[j]))};
  });
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  const holdout=rows.slice(panel.train),patterns={neither:0,firstOnly:0,secondOnly:0,both:0};
  for(const row of holdout)patterns[['neither','firstOnly','secondOnly','both'][+row.labels[0]+2*row.labels[1]]]++;
  const summaries={},perArm={},arms=protocol.arms;
  assert.equal(trajectories.length,arms.length);
  for(const [index,trajectory] of trajectories.entries()){
    const [mode,info]=arms[index],name=mode+'/'+info;
    assert.equal(trajectory.config.byteChangeModel,model);
    const earned=info==='earned',quiet=info==='quiet';
    assert.equal(trajectory.config.mode,mode);assert.equal(trajectory.config.information,earned||quiet?'value':info);
    assert.equal(trajectory.config.acquisitionRule,earned?'verified-excess-return.v1':quiet?'previous-quiet-read.v1':undefined);
    const tenant=protocol.version==='native-rule-return.v1'?'release-weeks-'+digest(JSON.stringify([data.kind,panel.paths])):'natural-file-'+data.panel;
    assert.equal(trajectory.config.tenantId,tenant);assert.equal(trajectory.config.informationBudget,panel.parents);
    assert.equal(trajectory.records.length,rows.length);
    const list=[],ids=new Set(),history=[];
    let spent=0,staticPreference;
    for(const [i,r] of trajectory.records.entries()){
      const {id,old,current,labels}=rows[i],{prior,query,action,task}=r;
      const at=10000+i*3000;
      assert.deepEqual(task,{id,phase:i<panel.train?'train':'eval',windowStart:at,windowEnd:at+1000,deadlineAt:at+2000});
      const operation=k=>'op1.'+digest(JSON.stringify([trajectory.config.tenantId,id,k]));
      assert.equal(r.operation,operation('verify-window-v1'));
      assert.equal(r.queryOperation,operation('inspect-byte-change-v1'));
      assert.equal(r.entry,i%2?'prospective':'ordinary');
      for(const d of [prior,query,action]){assert.equal(d.nodeId,id);assert.ok(!ids.has(d.id));ids.add(d.id);}
      assert.equal(query.context.parentDecisionId,prior.id);assert.equal(action.context.priorDecisionId,prior.id);
      assert.equal(action.context.informationDecisionId,query.id);
      assert.equal(prior.at,at);assert.equal(query.at,at);assert.ok(action.at>=task.windowEnd && action.at<=task.deadlineAt);
      assert.deepEqual(query.context.priorPredictions,prior.predictions);
      assert.equal(prior.context.metric,'file-change.v1');
      assert.deepEqual(prior.context.baselineDigests,Object.fromEntries(scopes.map((s,j)=>[s,digest(old[j])])));
      for(const d of [prior,action]){assert.equal(d.context.resourceBudget.total,2.6);assert.equal(d.context.resourceBudget.modelTokens,0);}
      const best=ps=>scopes.reduce((a,b)=>ps[b]>ps[a]?b:a);
      let priorPreference=best(prior.predictions);
      if(task.phase==='eval'&&mode==='static'){staticPreference??=priorPreference;priorPreference=staticPreference;}
      assert.equal(prior.context.actionDistribution.preferred,priorPreference);
      verifyAction(prior,'prior',scopes,tape[id]); verifyAction(action,'action',scopes,tape[id]);
      const q=query.chosenModel,s=q==='none'?null:q.slice('inspect:'.length),p=s===null?-1:scopes.indexOf(s);
      assert.ok(s===null||p>=0);
      assert.equal(query.context.quotedCost,.4);assert.equal(query.context.informationAllowance.spent,spent);
      assert.deepEqual(query.candidates,['none',...scopes.map(x=>'inspect:'+x)]);
      assert.deepEqual(query.behaviorProbabilities,Object.fromEntries(query.candidates.map(k=>[k,Number(k===q)])));
      assert.deepEqual(r.queryReads,s===null?[]:[s]);
      assert.equal(r.queryAttempts.length,Number(s!==null));
      if(i<panel.train || info==='none')assert.equal(s,null);
      if(mode==='reset'&&i>=panel.train)history.length=0;
      const historyWindow=history.slice(-32);
      const counts=[0,0,0,0];
      for(const item of historyWindow)counts[2*Number(item.bits[0])+Number(item.bits[1])]++;
      const n=historyWindow.length;
      let ps=[(1+counts[2]+counts[3])/(2+n),(1+counts[1]+counts[3])/(2+n)];
      const [first,second]=scopes;
      const previous=i?trajectory.records[i-1]:null;
      const source=previous?{taskId:rows[i-1].id,decisionId:previous.action.id,observedAt:previous.verifiedAt,active:rows[i-1].labels.some(Boolean)}:null;
      const group=source===null?'unavailable':source.active?'active':'quiet';
      let predictiveCells;
      if(model==='lagged-pair.v1'){
        const j=prior.context.windowForecast.joint,shuffled=task.phase==='eval'&&mode==='shuffled';
        assert.equal(j.shuffled,shuffled);assert.equal(j.version,model);
        assert.deepEqual(j.scopes,scopes);assert.deepEqual(j.source,source);if(source)assert.ok(source.observedAt<=prior.at);
        assert.deepEqual(j.windowIds,historyWindow.map(x=>x.id));assert.deepEqual(j.counts,counts);
        const bins={unavailable:[0,0,0,0],active:[0,0,0,0],quiet:[0,0,0,0]};
        const permutation=historyWindow.map((v,k)=>({v,key:digest(JSON.stringify(['lag-shuffle.v1',at,k]))}));
        if(shuffled)permutation.sort((a,b)=>a.key.localeCompare(b.key));
        historyWindow.forEach((item,k)=>{const bits=permutation[k].v.bits;bins[item.group][2*Number(bits[0])+Number(bits[1])]++;});
        const sampleSize=table=>table.reduce((a,b)=>a+b,0);
        const likelihood=table=>{
          let numerator=1,denominator=1;
          for(const size of table)for(let k=0;k<size;k++)numerator*=.5+k;
          for(let k=0;k<sampleSize(table);k++)denominator*=2+k;
          return numerator/denominator;
        };
        const base=likelihood(counts),split=Object.values(bins).reduce((p,t)=>p*likelihood(t),1),w=split/(base+split);
        near(j.logEvidence.conditional,Math.log(split));near(j.logEvidence.pooled,Math.log(base));
        assert.deepEqual(j.contextCounts,bins[group]);near(j.contextWeight,w);
        predictiveCells=counts.map((c,k)=>(1-w)*(c+.5)/(n+2)+w*(bins[group][k]+.5)/(sampleSize(bins[group])+2));
        predictiveCells.forEach((v,k)=>near(j.probabilities[k],v));
        ps=[predictiveCells[2]+predictiveCells[3],predictiveCells[1]+predictiveCells[3]];
        assert.ok(prior.policyVersion.includes(model)&&query.policyVersion.includes(model)&&action.policyVersion.includes(model));
      }else if(model){
        assert.deepEqual(prior.context.windowForecast.joint,{version:model,scopes,counts,windowIds:historyWindow.map(h=>h.id)});
        assert.ok(prior.policyVersion.includes(model)&&query.policyVersion.includes(model)&&action.policyVersion.includes(model));
      }else assert.equal(prior.context.windowForecast.joint,undefined);
      scopes.forEach((s,k)=>near(prior.predictions[s],ps[k]));
      // Independently enumerate all four outcomes, weighting their conditional action laws.
      const weights=predictiveCells??(model?counts.map(c=>(c+.5)/(n+2)):
        [(1-ps[0])*(1-ps[1]),(1-ps[0])*ps[1],ps[0]*(1-ps[1]),ps[0]*ps[1]]);
      const conditional=(j,label)=>{
        const masses=[0,0];let total=0;
        for(let k=0;k<4;k++){
          const bits=[k>>1,k%2];if(bits[j]!==Number(label))continue;
          total+=weights[k];for(let a=0;a<2;a++)masses[a]+=bits[a]*weights[k];
        }
        return masses.map(x=>x/total);
      };
      const noneValue=scopes.reduce((z,k,j)=>z+ps[j]*prior.behaviorProbabilities[k],0);
      near(query.predictions.none,noneValue);
      const gains=[];
      for(let j=0;j<2;j++){
        let value=0;
        for(const label of [false,true]){
          const after=conditional(j,label);
          const rootCells=Number((BigInt(2**48)*BigInt(after[0]>=after[1]?19:1))/20n);
          const law=rootCells/(2**48);
          value+=(label?ps[j]:1-ps[j])*(law*after[0]+(1-law)*after[1]);
        }
        const key='inspect:'+scopes[j];near(query.predictions[key],value);
        const gain=10.5*(value-noneValue)-.4;near(query.context.predictedGain[key],gain);gains.push(gain);
      }
      if(task.phase==='eval'&&info==='value'){
        if(s===null)assert.ok(Math.max(...gains)<=1e-10);
        else{near(gains[p],Math.max(...gains));assert.ok(gains[p]>=-1e-10);}
      }
      if(task.phase==='eval'&&info==='always'){assert.ok(p>=0);near(gains[p],Math.max(...gains));}
      if(earned){
        for(const d of [prior,query,action])assert.ok(d.policyVersion.includes('verified-excess-return.v1'));
        if(task.phase==='eval')auditReturnSelection(rows,trajectory.records,i,scopes,mode,query.context.verifiedAcquisition);
      }
      if(quiet){
        assert.equal(protocol.skill.version,'previous-quiet-read.v1');
        for(const d of [prior,query,action])assert.ok(d.policyVersion.includes(protocol.skill.version));
        if(task.phase==='eval'){
          const selected=group==='quiet'?'inspect:'+scopes[0]:'none';
          assert.deepEqual(query.context.verifiedAcquisition,{version:protocol.skill.version,context:group,source:previous?.action.id??null,selected});
          assert.equal(q,selected);
        }
      }
      if((!earned&&!quiet)||task.phase==='train')assert.equal(query.context.verifiedAcquisition,undefined);
      const posterior={...prior.predictions};
      if(s===null)assert.equal(r.queryArtifact,null);
      else {
        const o=r.queryArtifact;
        assert.equal(o.version,'file-byte-change-inspection.v1');
        assert.equal(o.taskId,id);assert.equal(o.operationId,r.queryOperation);assert.equal(o.decisionId,query.id);
        assert.equal(o.scope,s);assert.equal(o.at,task.windowEnd);
        assert.equal(o.bytes,current[p].toString('base64'));assert.equal(o.digest,digest(current[p]));
        assert.equal(o.qualifies,labels[p]);
        posterior[s]=Number(labels[p]);
        if(model){const other=1-p;posterior[scopes[other]]=conditional(p,labels[p])[other];}
        spent++;
      }
      scopes.forEach(k=>near(action.predictions[k],posterior[k]));
      assert.equal(action.context.actionDistribution.preferred,s===null?priorPreference:best(action.predictions));
      const chosen=action.chosenModel,j=scopes.indexOf(chosen);
      assert.equal(r.attempts.length,1);
      for(const a of [...r.attempts,...r.queryAttempts]){assert.match(a,/^attempt\./);assert.ok(!ids.has(a));ids.add(a);}
      assert.deepEqual(r.actionReads,[chosen]);assert.deepEqual(r.verificationReads,scopes);
      assert.deepEqual(r.artifact,{version:'file-change.v1',taskId:id,decisionId:action.id,operationId:r.operation,scope:chosen,digest:digest(current[j])});
      assert.ok(r.verifiedAt>=action.at && r.verifiedAt<=task.deadlineAt);
      const success=Number(labels[j]);
      const cost=.2+.0001*(task.windowEnd-task.windowStart)+1+.4+.5*(1-success)+.4*Number(s!==null);
      const net=10*success-cost;
      assert.equal(r.observedGoal,Boolean(success)); near(r.reportedNet,net);
      assert.equal(r.restarted,i+1===panel.train||i+1===panel.parents);
      if(task.phase==='train'||!['frozen','static'].includes(mode))history.push({id:prior.id+'/window',group,
        bits:task.phase==='eval'&&mode==='shuffled'&&model!=='lagged-pair.v1'?[labels[1],labels[0]]:labels});
      if(task.phase==='eval')list.push({id,chosen,success,net,query:s,priorChoice:prior.chosenModel,group,
        jointLogLoss:-Math.log(weights[2*Number(labels[0])+Number(labels[1])]),
        expectedGoals:scopes.reduce((z,k,h)=>z+action.behaviorProbabilities[k]*Number(labels[h]),0),
        exclusiveSecondary:!labels[0]&&labels[1],pastJointCounts:model?[...counts]:null,
        predictedGain:query.context.predictedGain[q],priorBrier:(prior.predictions[chosen]-success)**2,
        actionBrier:(action.predictions[chosen]-success)**2,
        allCandidatePriorBrier:scopes.reduce((z,k,n)=>z+(prior.predictions[k]-Number(labels[n]))**2,0)/scopes.length});
    }
    perArm[name]=list;
    const sum=k=>list.reduce((n,x)=>n+x[k],0);
    summaries[name]={tasks:list.length,goals:sum('success'),queries:spent,net:rounded(sum('net')),
      fixedBytesTimelyManifestExpectedGoals:rounded(sum('expectedGoals')),
      fixedBytesTimelyManifestExpectedNet:rounded(10.5*sum('expectedGoals')-2.2*list.length-.4*spent),
      predictedQueryGain:rounded(sum('predictedGain')),priorBrierOnExecuted:rounded(sum('priorBrier')/list.length),
      finalBrierOnExecuted:rounded(sum('actionBrier')/list.length),allCandidatePriorBrier:rounded(sum('allCandidatePriorBrier')/list.length),
      ...(protocol.version==='native-previous-window.v1'?{jointLogLossNats:rounded(sum('jointLogLoss')/list.length),byPreviousWindow:Object.fromEntries(['quiet','active','unavailable'].map(g=>{const items=list.filter(x=>x.group===g);return [g,{tasks:items.length,queries:items.filter(x=>x.query!==null).length,goals:items.reduce((a,x)=>a+x.success,0),net:rounded(items.reduce((a,x)=>a+x.net,0))}];}))}:{}),
      fullRunCpuMs:trajectory.resources.cpuMs,fullRunWallMs:rounded(trajectory.resources.wallMs)};
  }
  const activeKey=protocol.version==='native-rule-return.v1'?'full/earned':'full/value';
  const active=perArm[activeKey];
  const comparison=Object.fromEntries(Object.keys(perArm).filter(k=>k!==activeKey).map(name=>{
    const other=perArm[name],wins=[],losses=[];
    for(const [i,r] of active.entries()){
      const b=other[i];assert.equal(r.id,b.id);
      if(r.success>b.success)wins.push(r.id);
      if(r.success<b.success)losses.push(r.id);
    }
    return [name,{netDifference:rounded(summaries[activeKey].net-summaries[name].net),gainedGoals:wins,lostGoals:losses}];
  }));
  const fixed=scopes.map((s,i)=>{const goals=holdout.filter(r=>r.labels[i]).length;
    return {scope:s,goals,net:rounded(10.5*goals-2.2*holdout.length)};});
  // On fixed binary outcomes an exact read lets the downstream policy prefer a
  // changed scope whenever there is one. Relative to always preferring the first
  // scope, only second-only changes can add success probability.
  const grid=2n**48n,shift=Number((19n*grid)/20n-grid/20n)/Number(grid);
  const maxGross=10.5*shift*patterns.secondOnly;
  const alwaysQueryBound={scope:scopes[0],price:.4,secondOnly:patterns.secondOnly,
    maximumExpectedIncrementAtQuotedPrice:rounded(maxGross-.4*holdout.length),
    breakEvenReadPrice:rounded(maxGross/holdout.length),breakEvenSecondOnlyRate:rounded(.4/(10.5*shift)),
    assumption:'same 48-bit exploration, fixed bytes, every candidate can write a timely manifest, one exact read on every task'};
  const rareCases=active.flatMap((r,i)=>r.exclusiveSecondary?[{id:r.id,evalIndex:i+1,query:r.query,chosen:r.chosen,
    priorJointCounts:r.pastJointCounts,nextQuery:active[i+1]?.query??null,subsequentPaidReads:active.slice(i+1).filter(x=>x.query!==null).length}]:[]);
  const ruleContrasts=protocol.version==='native-rule-return.v1'?Object.fromEntries([
    ...Object.keys(comparison).map(k=>[k,summaries[k].net,summaries[k].fixedBytesTimelyManifestExpectedNet]),
    ...fixed.map(x=>['fixed/'+x.scope,x.net,x.net])
  ].map(([k,realized,expected])=>[k,{
    realized:rounded(summaries[activeKey].net-realized),
    integrated:rounded(summaries[activeKey].fixedBytesTimelyManifestExpectedNet-expected)
  }])):undefined;
  let ruleDiagnostics;
  if(ruleContrasts){
    // Additional comparisons after registration. Reconstruct realized actions
    // using the SAME final-stage tape, never reuse a draw from the prior stage.
    const records=trajectories[arms.findIndex(([m,i])=>m==='full'&&i==='earned')].records;
    const fixedRules={};
    for(const base of [...scopes,'online-prior'])for(const rule of ['never','after-quiet','after-active','always']){
      let realized=0,expected=0,reads=0;
      for(const [i,row] of holdout.entries()){
        const k=i+panel.train,activeBefore=rows[k-1].labels.some(Boolean);
        const read=rule==='always'||rule==='after-quiet'&&!activeBefore||rule==='after-active'&&activeBefore;
        const prefer=read?(row.labels[0]?scopes[0]:scopes[1]):base==='online-prior'?records[k].prior.context.actionDistribution.preferred:base;
        const threshold=Number((2n**48n)*BigInt(prefer===scopes[0]?19:1)/20n),p=threshold/2**48;
        realized+=10.5*Number(row.labels[Number(tape[row.id].action>=threshold)])-2.2-.4*read;
        expected+=10.5*(p*Number(row.labels[0])+(1-p)*Number(row.labels[1]))-2.2-.4*read;
        reads+=Number(read);
      }
      fixedRules[base+'/'+rule]={realized:rounded(realized),integrated:rounded(expected),reads};
    }
    const review=records.slice(panel.train).map((r,i)=>({id:r.task.id,context:r.query.context.verifiedAcquisition.context,
      winner:r.query.context.verifiedAcquisition.winner,chosen:r.query.chosenModel,originalModelGain:r.query.context.predictedGain['inspect:'+scopes[0]],
      changed:holdout[i].labels,observedGoal:r.observedGoal}));
    ruleDiagnostics={fixedRules,review,interpretation:'post-registration sensitivity under fixed bytes and timely execution; online-prior uses the full original prior forecasts'};
  }
  let transfer;
  if(protocol.skill){
    const skill=summaries['full/quiet'],contrast={};
    for(const k of ['full/none','full/value','static/none','static/always']){
      const x=summaries[k];
      contrast[k]={realized:rounded(skill.net-x.net),integrated:rounded(skill.fixedBytesTimelyManifestExpectedNet-x.fixedBytesTimelyManifestExpectedNet)};
    }
    for(const x of fixed)contrast['fixed/'+x.scope]={realized:rounded(skill.net-x.net),integrated:rounded(skill.fixedBytesTimelyManifestExpectedNet-x.net)};
    transfer={version:protocol.skill.version,contrast,passed:Object.values(contrast).every(v=>v.realized>0&&v.integrated>0)};
    const simulated=ruleDiagnostics.fixedRules['online-prior/after-quiet'];
    near(simulated.realized,skill.net);near(simulated.integrated,skill.fixedBytesTimelyManifestExpectedNet);
  }
  return {panel:data.panel,alwaysQueryBound,rareCases,...(transfer?{transfer}:{}),...(ruleContrasts?{ruleContrasts,ruleDiagnostics}:{}),model:model??'independent',firstEval:holdout[0].id,lastEval:holdout.at(-1).id,train:panel.train,holdout:holdout.length,
    rawTestChanges:patterns,alwaysChoose:fixed,perfectInformationGoalCeiling:holdout.length-patterns.neither,summaries,comparison,
    gatePassed:ruleContrasts?Object.values(ruleContrasts).every(x=>x.realized>0&&x.integrated>0):protocol.version==='native-previous-window.v1'?null:comparison['full/none'].netDifference>0&&comparison['static/none'].netDifference>0,
    historicalBehaviorProbability:null,productionValue:null};
}

if(process.argv[1] && import.meta.url===(await import('node:url')).pathToFileURL(path.resolve(process.argv[1])).href){
  const [protocolFile,dataFile,dir,out,model]=process.argv.slice(2);
  const p=read(protocolFile),data=read(dataFile),tape=read(path.join(dir,data.panel+'-tape.json'));
  const runs=p.arms.map(([m,i])=>JSON.parse(gunzipSync(fs.readFileSync(path.join(dir,[data.panel,m,i,...(model?[model]:[])].join('-')+'.json.gz')))));
  const catalog=data.kind==='npm-release-weeks.v1'?read(path.join(path.dirname(dataFile),'release-catalog.json')):undefined;
  const result=scoreNatural(p,data,tape,runs,model,catalog);
  fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({panel:result.panel,passed:result.gatePassed,arms:Object.fromEntries(Object.entries(result.summaries).map(([k,s])=>[k,[s.goals,s.queries,s.net]]))}));
}
