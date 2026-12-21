// Independent score for the fixed 32 + 36 task study. No policy, domain,
// sampler or learner imports. Caller supplies the pinned task row and source.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {auditHorizonSource,scoreHorizonTraining} from './evidence-horizon-source.mjs'
import {scoreFileTrajectory} from './score-file-trajectory.mjs'
import {inspectTrajectoryOutcome} from './file-trajectory-evidence.mjs'
import {auditFileActionReceipt} from './lib/file-action-audit.mjs'

const roles=['a','b']
const entropy={method:'host-uniform-48.v1',sourceId:'horizon-test.v1'}
const memory={version:'coupled-task-evidence.v1',halfLifeTasks:4}
const trainingTypes={ordinary:undefined,paired:'paired-coverage.v1',investment:'pair-investment.v1',shared:'pair-budget.v1'}
const rounded=x=>Number(x.toFixed(6))
const close=(actual,expected)=>assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<1e-9,actual+' vs '+expected)
const sum=xs=>xs.reduce((a,b)=>a+b,0)

// Deliberately common deterministic numbers across alternatives, roles and rows.
// The receipt must satisfy both this tape and the registered interval law.
export function investmentDraw(id,stage){
  return createHash('sha256').update(['paired-horizon.v1',-1,id,stage].join('/')).digest().readUIntBE(0,6)
}

function file(revision,bit){
  const data={schema:'config.v1',revision,unit:'ms',value:bit==='1'?42:-1}
  return Buffer.from(JSON.stringify(data)).toString('base64')
}

// The ordinary successor scorer checks transitions starting at evaluation
// index 1. Close index 0 using the audited final training prior and its label.
function bootstrap(source,labels,mode,first){
  const {conditionalEvidence:state}=first.context
  const last=source.training.events.at(-1)
  const action=last.receipt.chosenModel, bit=action==='a'?2:1, label=labels[action].at(-1)
  assert.equal(typeof label,'boolean')
  const keep=2**(-1/4)
  const selected=last.originalReceipt.context.conditionalEvidence.mass.map((p,i)=>Boolean(i&bit)===label?p:0)
  const total=sum(selected)
  assert.ok(total>0)
  const posterior=selected.map(p=>p/total)
  const frozen=mode==='static'||mode==='frozen'
  const expected=frozen?posterior:mode==='reset'?Array(12).fill(1/12):posterior.map((_,j)=>{
    const regime=Math.floor(j/4)
    return sum(posterior.map((p,i)=>{
      const mismatches=Number(Boolean((i^j)&1))+Number(Boolean((i^j)&2))
      const weight=(1-keep)/3+(Math.floor(i/4)===regime?keep:0)
      const prob=regime===0?Number(!mismatches):regime===1?(1-keep)**mismatches*keep**(2-mismatches):
        [keep,0,1-keep][mismatches]
      return p*weight*prob
    }))
  })
  const {mass,...rest}=state
  assert.deepEqual(rest,{...memory,scopes:roles,tick:frozen?32:mode==='reset'?1:33,
    taskAt:frozen?last.originalReceipt.at:first.at,observed:frozen?{[action]:label}:{}})
  assert.equal(mass.length,12)
  expected.forEach((p,i)=>close(mass[i],p))
}

function scoreRun(exported,row,phase,plan){
  const train=phase==='train', n=train?32:36, start=train?1_000_000:1_200_000
  const a=row[phase+'A'],b=row[phase+'B']
  for(const tape of [a,b])assert.ok(typeof tape==='string'&&tape.length===n&&/^[01]+$/.test(tape))
  assert.equal(exported.events.length,n)
  let goals=0,reads=0,brier=0,net=0
  let baseline={a:file(0,'1'),b:file(0,'1')}
  for(const [i,event] of exported.events.entries()){
    const {originalReceipt:prior,queryReceipt:query,receipt:action,evidence}=event
    const {task,observation}=evidence.raw
    const id=phase+'-'+i, windowStart=start+3000*i
    const windowEnd=windowStart+1000,deadlineAt=windowStart+2000
    assert.equal(event.taskId,id)
    assert.deepEqual(task,{phase,windowStart,windowEnd,deadlineAt})
    assert.deepEqual(evidence.raw.baseline,baseline)
    baseline={a:file(i+1,a[i]),b:file(i+1,b[i])}
    assert.deepEqual(observation.files,baseline)
    assert.equal(observation.at,deadlineAt)
    assert.equal(prior.at,windowStart)
    assert.equal(query.at,windowStart)
    assert.equal(action.at,windowEnd)
    assert.equal(query.nodeId,id)
    assert.equal(query.context.parentDecisionId,prior.id)
    assert.deepEqual(query.context.priorPredictions,prior.predictions)
    assert.equal(query.policyVersion,plan.query)
    assert.equal(event.policyVersion,plan.version)
    const budget={unit:'work-credit',total:2.2+.4*Number(reads<12),modelTokens:0,
      actionAttempts:1,informationAttempts:Number(reads<12)}
    assert.deepEqual(query.context.resourceBudget,budget)
    const read=Number(query.chosenModel!=='none')
    assert.equal(evidence.queryAttemptCount??0,read)
    if(read){
      const observed=evidence.raw.query.observation
      assert.equal(observed.at,windowEnd)
      assert.equal(observed.bytes,observation.files[observed.scope])
    }
    for(const [stage,d] of [['prior',prior],['action',action]]){
      const c=d.context
      assert.equal(d.nodeId,id)
      assert.deepEqual(d.candidates,roles)
      assert.equal(d.policyVersion,plan.version)
      assert.equal(c.mode,plan.mode)
      assert.equal(c.informationPolicy,plan.information)
      assert.equal(c.informationLookahead,plan.lookahead)
      assert.deepEqual(c.conditionalMemory,memory)
      assert.deepEqual(c.skill,plan.anchor)
      assert.deepEqual(c.resourceBudget,budget)
      for(const [key,value] of Object.entries(task))assert.equal(c[key],value)
      assert.deepEqual(c.actionRandomization,{...entropy,stage,numerator:investmentDraw(id,stage)})
      if(!train){
        assert.equal(c.remainingTasks,n-i)
        assert.deepEqual(c.informationAllowance,{version:'file-information-budget.v1',limit:12,spent:reads,remaining:12-reads})
        const scores=prior.context.expectedNetValue
        const joint=['evidence-joint-action.v1','evidence-joint-action-source.v1','evidence-cross-role.v1',
          'evidence-cross-role-source.v1','evidence-cross-role-local.v1','evidence-marginal.v1',
          'evidence-marginal-source.v1','evidence-marginal-local.v1','evidence-joint-filter.v1',
          'evidence-joint-filter-source.v1','evidence-joint-filter-local.v1','evidence-joint-filter-sparse.v1',
          'evidence-contingent.v1','evidence-contingent-source.v1','evidence-contingent-sparse.v1',
          'evidence-contingent-sparse-source.v1','evidence-partition.v1','evidence-partition-source.v1',
          'evidence-partition-stable.v1','evidence-partition-fixed.v1','evidence-partition-reserve.v1',
          'evidence-synergy.v1','evidence-synergy-myopic.v1'].includes(plan.lookahead)
        const best=joint?prior.context.horizon.experiment.preferred:scores.b>scores.a?'b':'a'
        auditFileActionReceipt(d,{stage,best,entropy,numerator:investmentDraw(id,stage)})
        if(plan.lookahead==='locked-successor.v1'){
          // All pinned file revisions change, including those not selected.
          const count=plan.mode==='reset'?0:32, p=(1+count)/(2+count)
          assert.deepEqual(c.windowForecast,{context:'file-task/1000',horizonMs:1000,at:windowStart,priorAlpha:1,
            priorBeta:1,maxRecent:32,predictions:{a:p,b:p},samples:{a:count,b:count}})
          if(!read)assert.deepEqual(d.predictions,prior.predictions)
          for(const s of roles){
            const v=d.predictions[s]
            close(c.expectedNetValue[s],10*v-.2-.1-1-.4-.5*(1-v)-(stage==='action' ? .4*read : 0))
          }
        }
      }
    }
    const outcome=inspectTrajectoryOutcome(event,exported.operations)
    assert.ok(outcome.ok,outcome.reason)
    // An unbound manifest is a failed goal under the general tariff. It
    // cannot stand in for a verified negative label in this fixed fixture.
    const digest=createHash('sha256').update(Buffer.from(baseline[action.chosenModel],'base64')).digest('hex')
    assert.deepEqual(JSON.parse(observation.artifact),{version:'valid-config-change.v1',taskId:id,
      decisionId:action.id,operationId:event.operationId,scope:action.chosenModel,digest})
    const goal=Number((action.chosenModel==='a'?a:b)[i])
    assert.equal(outcome.goal,goal)
    assert.equal(event.outcome,goal?'goal-verified':'tool-completed')
    assert.equal(evidence.verdict.goalAchieved,Boolean(goal))
    assert.equal(evidence.verdict.conditionalEligible,true)
    close(evidence.verdict.netValue,outcome.net)
    close(outcome.net,10.5*goal-2.2-.4*read)
    goals+=goal
    net+=outcome.net
    reads+=read
    brier+=(prior.predictions[action.chosenModel]-goal)**2
  }
  assert.equal(exported.operations.records.length,n+reads)
  assert.ok(reads<=(train?0:12))
  return {goals,reads,net,brier:brier/n}
}

const streamVersions={stream:'evidence-stream.v1',passive:'evidence-stream.v1',
  fixed:'evidence-stream-source.v1',fixedPassive:'evidence-stream-source.v1'}
const reliabilityVersions={guard:'evidence-reliability-guard.v1',learn:'evidence-reliability.v1',
  joint:'evidence-stream-joint.v1',jointPassive:'evidence-stream-joint.v1',
  passive:'evidence-reliability.v1',fixed:'evidence-reliability-source.v1',fixedPassive:'evidence-reliability-source.v1',
  stream:'evidence-stream.v1',oldPassive:'evidence-stream.v1'}
const jointVersions={...reliabilityVersions,combined:'evidence-joint-action.v1',free:'evidence-joint-action.v1',
  source:'evidence-joint-action-source.v1',sourceFree:'evidence-joint-action-source.v1'}
const crossVersions={cross:'evidence-cross-role.v1',free:'evidence-cross-role.v1',source:'evidence-cross-role-source.v1',
  sourceFree:'evidence-cross-role-source.v1',local:'evidence-cross-role-local.v1',localFree:'evidence-cross-role-local.v1',
  baseline:'evidence-joint-action-source.v1'}
const marginalVersions={cross:'evidence-marginal.v1',free:'evidence-marginal.v1',source:'evidence-marginal-source.v1',
  sourceFree:'evidence-marginal-source.v1',local:'evidence-marginal-local.v1',localFree:'evidence-marginal-local.v1',
  baseline:'evidence-cross-role.v1'}
const filterVersions={filter:'evidence-joint-filter.v1',free:'evidence-joint-filter.v1',
  frozen:'evidence-joint-filter-source.v1',local:'evidence-joint-filter-local.v1',prior:'evidence-marginal-local.v1',
  sparse:'evidence-joint-filter-sparse.v1',sparseFree:'evidence-joint-filter-sparse.v1',baseline:'evidence-marginal.v1'}
const contingentVersions={contingent:'evidence-contingent.v1',free:'evidence-contingent.v1',
  frozen:'evidence-contingent-source.v1',prior:'evidence-marginal-local.v1',sparse:'evidence-contingent-sparse.v1',
  sparseFree:'evidence-contingent-sparse.v1',sparseFrozen:'evidence-contingent-sparse-source.v1',baseline:'evidence-joint-filter.v1'}
const partitionVersions={partition:'evidence-partition.v1',free:'evidence-partition.v1',
  frozen:'evidence-partition-source.v1',stable:'evidence-partition-stable.v1',fixed:'evidence-partition-fixed.v1',
  baseline:'evidence-contingent.v1',baselineFree:'evidence-contingent.v1',
  prior:'evidence-contingent-source.v1',priorFree:'evidence-contingent-source.v1'}
const reserveVersions={reserve:'evidence-partition-reserve.v1',partition:'evidence-partition.v1',
  free:'evidence-partition.v1',frozen:'evidence-partition-source.v1',
  baseline:'evidence-contingent.v1',prior:'evidence-contingent-source.v1'}
const studyVersions={synergy:{full:'evidence-synergy.v1',oneGroup:'evidence-synergy-myopic.v1',free:'evidence-synergy.v1'},
  investment:streamVersions,stream:streamVersions,reliability:reliabilityVersions,
  'joint-action':jointVersions,'cross-role':crossVersions,marginal:marginalVersions,
  'joint-filter':filterVersions,contingent:contingentVersions,partition:partitionVersions,reserve:reserveVersions}
export function scoreInvestment({row,source,trial,training,policy,study='investment'}){
  const {skill,training:collection}=source,{exported}=trial
  assert.ok(Object.hasOwn(trainingTypes,training))
  assert.ok(Object.hasOwn(studyVersions,study))
  const versions=studyVersions[study]
  const filtered=['joint-filter','contingent','partition','reserve','synergy'].includes(study)
  if(filtered)assert.ok(Object.hasOwn(versions,policy))
  const streaming=study!=='investment'&&Object.hasOwn(versions,policy)
  assert.ok(streaming||['full','static','frozen','reset','shuffled','myopic','blind','successor'].includes(policy))
  assert.ok(/^(prior-[ab]|holdout-0[1-8])$/.test(row.id))
  if(study!=='investment'){
    assert.equal(training,'ordinary')
    assert.ok(row.id.startsWith('holdout-'))
    assert.equal(exported.tenantId,'test/continuation')
  }else assert.equal(exported.tenantId,/([a1357])$/.test(row.id)?'test/replica-1':'test/replica-2')
  const collectionVersion=trainingTypes[training]
  assert.deepEqual(skill.source.config,{tenantId:'test/training',scopes:roles,seed:11,mode:'full',
    objective:'valid-config',information:'none',forecast:'task-window',conditionalMemory:memory,
    actionSampling:'epsilon-uniform-48.v1',actionEntropy:entropy,...(collectionVersion?{horizonTraining:collectionVersion}:{})})
  assert.equal(skill.id,'horizon-source')
  assert.equal(skill.createdAt,1_095_500)
  assert.equal(skill.validUntil,2_096_000)
  const {cutoff,labels}=auditHorizonSource(skill,collection)
  const trainingScore=scoreHorizonTraining(skill,collection)
  const suffix='/coupled-task-evidence.v1/half-life.4/epsilon-uniform-48.v1/action-entropy.horizon-test.v1'
  const trainSuffix=(collectionVersion?'/'+collectionVersion:'')+suffix
  const train=scoreRun(collection,row,'train',{mode:'full',information:'none',
    version:'valid-config-change.v1/full/task-window.v1'+trainSuffix,query:'file-information.v1/none'+trainSuffix})
  assert.equal(trainingScore.samples,32)
  assert.equal(trainingScore.verifiedGoalCount,train.goals)
  close(trainingScore.realizedNet,train.net)
  close(trainingScore.totalCost,10*train.goals-train.net)

  const horizon=streaming||policy==='myopic'||policy==='blind'
  const lookahead=streaming?versions[policy]:horizon?'evidence-renewal-myopic.v1':'locked-successor.v1'
  const mode=horizon||policy==='successor'?'full':policy
  const information=filtered?(['free','sparseFree','baselineFree','priorFree'].includes(policy)?'none':'value'):
    (study==='marginal'&&policy==='baseline')||['myopic','successor','stream','fixed','guard','learn','joint','combined','source','cross','local'].includes(policy)?'value':'none'
  const anchor={id:skill.id,digest:skill.digest,sourceTenant:collection.tenantId,sourceCutoff:cutoff,resourceBudget:skill.executionBudget}
  const tail='/'+lookahead+'/query-budget.12'+(mode==='shuffled'?'/observed-scope-permutation.v1':'')+suffix
  const version='valid-config-change.v1/'+mode+'/task-window.v1/skill.'+skill.digest+'/inspection.'+information+tail
  const query='file-information.v1/'+information+tail
  const scored=scoreFileTrajectory(exported,{horizonSource:source,minEss:36,minSamples:36})
  assert.ok(scored.identifiable,scored.reason)
  assert.equal(scored.samples,36)
  assert.equal(scored.policyEffect.identifiable,false)
  assert.equal(scored.costUnit,'work-credit')
  if(!horizon)bootstrap(source,labels,mode,exported.events[0].originalReceipt)
  const test=scoreRun(exported,row,'eval',{mode,lookahead,information,anchor,version,query})
  if(study==='partition'||study==='reserve'||study==='synergy'){
    if(information==='none')assert.equal(test.reads,0)
    for(let i=0;i<36;i+=3){
      const acquired=exported.events.slice(i,i+3).filter(e=>e.queryReceipt.chosenModel!=='none')
      assert.ok(acquired.length<=1,'more than one inspection in a partition group')
      for(const {receipt,queryReceipt} of acquired)
        assert.equal(queryReceipt.chosenModel,'inspect:'+(receipt.chosenModel==='a'?'b':'a'))
    }
  }
  assert.equal(scored.verifiedGoalCount,test.goals)
  close(scored.realizedNet,test.net)
  close(scored.priorBrier,test.brier)
  close(scored.costs.total,10*test.goals-test.net)
  return {trainGoals:train.goals,trainNet:rounded(train.net),goals:test.goals,reads:test.reads,
    net:rounded(test.net),brier:rounded(test.brier),total:rounded(train.net+test.net)}
}
