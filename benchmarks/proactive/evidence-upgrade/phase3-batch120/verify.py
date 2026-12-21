"""Recompute stopping, action laws, physical outcomes and attribution from frozen receipts."""
from base64 import b64decode, b64encode
from collections import Counter
import gzip
import importlib.util
import json
from math import isfinite
from pathlib import Path
import sys

from source import HERE, PROTOCOL, protocol, observations, series
REPO = HERE.parents[3]
# Reuse the prior independent file, sampling, audit-chain and calibration contracts.
base = importlib.util.spec_from_file_location('b106', HERE.parent/'phase3-batch106/verify.py')
prior = importlib.util.module_from_spec(base)
base.loader.exec_module(prior)
check, sha, SCOPES = prior.check, prior.sha, prior.SCOPES
advance, update, predict = prior.advance, prior.update, prior.predict
digests, check_learning, check_ledger = prior.digests, prior.check_learning, prior.check_ledger
acquisition, action, aggregate = prior.acquisition, prior.action, prior.aggregate
INPUTS = 'fbfef0670d6ef87ab32c2bb195dcdef0cf086ca8dab56de23577fe96907465ac'
original_path=sys.path.copy()
sys.path.append(str(HERE.parent/'phase3-batch114'))
from design import solve
from oracle import reserve
from oracle import step, law, GRID, initial, project, condition, experts, forecast, KEEP
sys.path[:] = original_path
from math import log


def version(arm):
    return 'tracking-task-evidence.v1'


def serialize(v,states):
    return {k:dict(mass=list(mass),successes=wins,failures=misses,weight=weight)
            for k,(mass,wins,misses,weight) in states.items()}


def revision(i, values):
    return {s:b64encode(json.dumps(dict(schema='config.v1', revision=i, value=values[j] if i else 1,
        unit='ms'), separators=(',',':')).encode()).decode() for j,s in enumerate(SCOPES)}


AUDITS={'lottery':'audit-lottery.v1','learned':'audit-learned.v1','timing':'audit-timing.v1','permuted':'audit-permuted.v1'}
ARCHIVE='a26a5c351c89d2abcb86370c5785325fe289b9f9a85b66e7b21d0c189acd5c2c'
CELLS=['stay-hit','stay-miss','switch-hit','switch-miss']


def audit_quote(p,q,case,i,prev,arm):
    version=AUDITS[arm]
    h=24-i
    probs=p['behaviorProbabilities']
    j=max(SCOPES,key=probs.get)
    alt=SCOPES[1-SCOPES.index(j)]
    key='inspect:'+j
    now=sum(p['predictions'][s]*probs[s] for s in SCOPES)
    selected=prev['decision']['chosenModel']
    y=case['values'][i-1][SCOPES.index(selected)]
    cell=('stay' if j==selected else 'switch')+('-hit' if 0<=y<=1000 else '-miss')
    offer=dict(version=version,remainingTasks=h,preferred=j,cell=cell,returnBoundClaimed=False,
        previousDecisionId=prev['decision']['id'])
    if arm=='lottery':
        cut=GRID//(h+1)
        u=case['draws'][i][2]
        assert q['context']['randomization']==dict(method='host-uniform-48.v1',sourceId='audit-draws',numerator=u)
        assert q['context']['assumption']=='single read, pre-action audit hazard, stable revisions, shared action draw, timely verification'
        assert type(q['context']['randomization']['numerator']) is int
        forecast=(19*GRID//20-GRID//20)/GRID*(1-p['predictions'][j])*p['predictions'][alt]
        offer.update(reason='lottery',forecast=forecast,cut=cut)
        probability=cut/GRID
        action=key if u<cut else 'none'
        gain=10.5*forecast-.4
    else:
        assert q['context']['assumption']=='verified paired redirect gain, independent future offers sampled from training cells, no return bound'
        forecast,gain=price(offer,arm,h,now,p,j,alt)
        action=key if gain>1e-12 else 'none'
        probability=int(action==key)
    check(q['context']['auditOffer'],offer)
    assert q['context']['auditOffer']['returnBoundClaimed'] is False
    check(q['context']['predictedGain'],{'none':0.,key:gain})
    check(q['predictions'],{'none':now,key:now+forecast})
    assert q['candidates']==['none',key] and q['chosenModel']==action
    assert q['behaviorProbabilities']=={'none':1-probability,key:probability}
    return action,max(0.,gain)

REVIEWS={'responsive':'audited-read.v1'}
REFERENCE={'guard':'reference-viable.v1','reference':'reference-ungated.v1',**AUDITS}
POLICY=dict(**REFERENCE,responsive='responsive-audit.v1')


def quote(p,q,masses,n,arm,miss):
    rule=REFERENCE[arm]
    h=min(5,24-n)
    v=reserve(tuple(masses[s] for s in SCOPES),((1,)*n,)*2,h,True)
    j=SCOPES[v['target']]
    key='inspect:'+j
    plan=dict(version=rule,remainingTasks=24-n,horizon=h,preferred=j,enabled=True,
        missDecisionId=miss,consumer='reference-only',returnBoundClaimed=False,
        windowChanges={s:[True]*n for s in SCOPES},buyGain=v['gain'],waitOption=v['wait'],
        waitSpendProbability=v['spend'])
    assert arm=='guard'
    plan.update(consumer=rule,quotePolicy=REFERENCE['reference'],condition='verified-rescue',suffixWindows=4,guard=True)
    assert q['context']['referencePlan']['guard'] is True
    assert q['context']['assumption']=='reference-only quote; last four decisions after a verified rescue, timely exogenous revisions and shared action draws'
    assert q['context']['referencePlan']['returnBoundClaimed'] is False
    check(q['context']['referencePlan'],plan)
    diff=v['gain']-v['wait']
    choice=key if diff>1e-12 else 'none'
    check(q['context']['predictedGain'],{'none':0.,key:diff})
    check(q['predictions'],{'none':v['now'],key:v['paid']})
    assert q['candidates']==['none',key] and q['chosenModel']==choice
    assert q['behaviorProbabilities']=={k:int(k==choice) for k in ['none',key]}
    return choice,max(0.,diff)


def derive_suffix(arm,case,t,records,cond,raw,origin,refActions):
    if arm not in ('guard','learned','permuted') or origin is None or t<20:return
    r=records[origin]
    actual=r['decision']['chosenModel']
    ref=refActions[origin]
    if ref==actual or not r['verdict']['goalAchieved']:return
    assert r['information']['observation']['qualifies'] is False
    # Replay only acquired feedback. Hypothetical histories are kept separate.
    def probs(extra=False):
        states={s:project(initial) for s in SCOPES}
        for i in range(t):
            seen={refActions[i]}
            if i==origin and extra:seen.add(actual)
            labels={s:int(0<=case['values'][i][SCOPES.index(s)]<=1000) for s in seen}
            states={s:step(m,labels.get(s)) for s,m in states.items()}
        return {s:forecast(m) for s,m in states.items()}
    def rank(z):return SCOPES[int(law(*(raw[s]*z[s] for s in SCOPES))[1]>.5)]
    base=probs()
    check(base,cond)
    rich=probs(extra=True)
    follow=[records[i]['decision']['id'] for i in range(origin+1,t) if refActions[i]==actual]
    out=dict(version=REFERENCE[arm],source=r['information']['decision']['id'],rescue=r['decision']['id'],
        scope=actual,followUps=follow,referencePreferred=rank(base),extraPreferred=rank(rich),
        conditional=rich[actual],reason='use',applied=True,assumedSuccess=None,priorDecisionId=None,protectedPreferred=None)
    if arm in ('guard','learned','permuted'):
        from game import audit
        proof=audit(records,case,origin,t,refActions)
        out['viability']=proof
        if out['extraPreferred'] not in proof['safe']:
            preferred,=proof['safe']
            out.update(reason='protect',applied=False,protectedPreferred=preferred)
    if out['applied']:cond[actual]=rich[actual]
    return out


def review(prefix, rule, values, cond, raw):
    """Rescore both hypotheses from the start of training, using only
    the original actions and the independently checked paid scope."""
    source=next((i for i,r in enumerate(prefix) if r['information']['attempts']),None)
    if source is None or rule not in REVIEWS.values():
        return None
    origin=prefix[source]
    target=origin['information']['observation']['scope']
    if target==origin['decision']['chosenModel']:
        return None
    full=shadow=project(initial)
    a=b=1.
    first=None
    ids=[]
    for j,r in enumerate(prefix):
        chosen=r['decision']['chosenModel']==target
        value=int(0<=values[j][SCOPES.index(target)]<=1000)
        if chosen and 0<j-source<=4:
            ids.append(r['decision']['id'])
            f,g=forecast(full),forecast(shadow)
            a*=f if value else 1-f
            b*=g if value else 1-g
            if first is None and a<b:
                first=j-source
        full=step(full,value if chosen or j==source else None)
        shadow=step(shadow,value if chosen else None)
    check(cond[target],forecast(full))
    age=len(prefix)-source
    def preferred(p):
        x,y=(raw[s]*(p if s==target else cond[s]) for s in SCOPES)
        return SCOPES[int(law(x,y)[1]>.5)]
    f,g=forecast(full),forecast(shadow)
    left,right=preferred(f),preferred(g)
    reason='use'
    if first is not None:
        reason='contradicted'
    elif age>4:
        reason='expired'
    elif a<=b and left!=target and right==target:
        reason='preserve-exposure'
    if reason!='use':
        cond[target]=g
    return dict(version=rule,source=origin['information']['decision']['id'],age=age,scope=target,
                shadow=serialize('tracking-task-evidence.v1',{target:shadow})[target],followUps=ids,
                fullLikelihood=a,shadowLikelihood=b,defeatAt=first,fullP=f,shadowP=g,
                fullPreferred=left,shadowPreferred=right,reason=reason)


def buy(p,q,masses,n,arm):
    keys=['none','inspect:s0','inspect:s1']
    h=min(5,24-n)
    v=solve(tuple(masses[s] for s in SCOPES),((1,)*n,)*2,h)
    gain=[0.,v['raw'][1]-v['wait'],v['raw'][2]-v['wait']]
    best=2 if gain[2]>gain[1]+1e-12 else 1
    choice=keys[best] if gain[best]>1e-12 else 'none'
    def names(values):
        return dict(zip(keys,values))
    now=v['immediate']
    plan=dict(version=POLICY[arm],remainingTasks=24-n,horizon=h,noReadGoals=v['goals'][0],
              expectedGoals=names(v['goals']),buyGain=names(v['raw']),
              waitOption=v['wait'],waitSpendProbability=v['spend'],threshold=v['wait'],
              currentActionLocked=False,consumer='audited-read.v1',returnBoundClaimed=False,
              windowChanges={s:[True]*n for s in SCOPES},
              quotePolicy=POLICY[arm],referenceImmediate=names(now),
              omissionGoals=names(v['masked']),creditComponents={})
    for j in (1,2):
        current=10.5*(now[j]-now[0])
        change=10.5*(v['masked'][j]-v['goals'][0])-current
        label=10.5*(v['goals'][j]-v['masked'][j])
        check(current+change+label-.4,v['raw'][j])
        plan['creditComponents'][keys[j]]=dict(current=current,actionFeedback=change,label=label)
    check(q['context']['stopping'],plan)
    check(q['context']['predictedGain'],names(gain))
    assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
    check(q['predictions'],names(now))
    assert q['candidates']==keys and q['chosenModel']==choice
    assert q['behaviorProbabilities']=={k:int(k==choice) for k in keys}
    return choice,max(gain)


def score(spec, case, arm, trace,archive=False):
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == (ARCHIVE if archive else INPUTS)
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith(('v24.','v22.'))
    state = trace['state']
    mode = arm if arm in ('static','frozen','reset','shuffled') else 'full'
    rule=POLICY.get(arm)

    reference=arm in REFERENCE
    origin=miss=None
    refActions=[]
    info='value' if rule else 'none'
    memory = dict(version=version(arm), halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=1,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    if arm=='lottery':config['informationEntropy']=dict(method='host-uniform-48.v1',sourceId='audit-draws')
    if rule:
        config['acquisitionRule'] = rule
    if mode == 'shuffled':
        config['feedbackAblation'] = 'observed-scope-permutation.v1'
    assert state['config'] == config
    assert len(state['records']) == len(trace['receipts']) == len(trace['meters']) == 24
    assert state['initial'] == revision(0, None)
    verify, used = check_ledger(state, trace)
    ids, reads, history, events = set(), 1, [], []
    totals = {'train': Counter(), 'eval': Counter()}
    last = dict(user=0, system=0, wall=0.)
    base = state['initial']
    misses, queries, choices = [], [], []
    costs = spec['costs']
    for i, r in enumerate(state['records']):
        train = i < 8
        phase, task, start = 'train' if train else 'eval', 'window-'+str(i), 10000+i*3000
        end = start+1000
        frozen = not train and mode in ('frozen','static')
        reset = not train and mode == 'reset'
        policy = 'none' if train else info
        if i == 0 or reset:
            history, events, tick = [], [], 0
            masses = {s:initial for s in SCOPES}
        if not frozen:
            masses = {s: project(m) for s, m in masses.items()}
            tick += 1
            observed = {}
            clock = start
        expected_task = dict(id=task, phase=phase, windowStart=start, windowEnd=end, deadlineAt=end+1000)
        if not train:
            expected_task['remainingTasks'] = 24-i
        assert r['task'] == expected_task and r['applied'] and r['baseline'] == base
        orig = trace['receipts'][i]
        p, q = json.loads(orig['admission'])
        a = json.loads(orig['action'])
        assert (p, q, a) == (r['priorDecision'], r['information']['decision'], r['decision'])
        for d in (p, q, a):
            assert d['nodeId'] == task and d['at'] == (end if d is a else start)
            assert d['id'] not in ids and memory['version'] in d['policyVersion']
            ids.add(d['id'])
            assert d['budget'] == dict(tokens=0, cost=None, wallClockMs=2000)
            assert d['context']['resourceBudget'] == dict(modelTokens=0, unit='work-credit',
                total=2.6 if reads else 2.2, actionAttempts=1, informationAttempts=int(reads > 0))
            assert d['context']['informationAllowance'] == dict(version='file-information-budget.v1',
                limit=1, spent=1-reads, remaining=reads)
        # Bind the complete version, including the actual training mode
        # and feedback path. A valid substring alone is insufficient.
        suffix='/query-budget.1'
        if mode=='shuffled':
            suffix+='/observed-scope-permutation.v1'
        if arm=='lottery':suffix+='/entropy.audit-draws'
        suffix+='/'+version(arm)+'/half-life.8'
        suffix+='/epsilon-uniform-48.v1/action-entropy.common-draws'
        acquisition_version='/'+rule if rule else ''
        if arm in ('learned','timing','permuted'):
            acquisition_version+='/audit-model.'+weights()['digest']
        acting_mode='full' if train else mode
        action_version=acquisition_version
        assert p['policyVersion']==a['policyVersion']==(
            'valid-config-change.v1/'+acting_mode+action_version+'/task-window.v1'+suffix)
        assert q['policyVersion']=='file-information.v1/'+policy+acquisition_version+suffix
        assert p['taskType']==a['taskType']=='verified-file-change'
        assert q['taskType']=='file-information-choice' and q['context']['unit']=='work-credit'
        assert 'response' not in p['context'] and 'response' not in q['context']
        ctx=p['context']
        assert ctx['informationPolicy']==a['context']['informationPolicy']==policy
        for key in ('conditionalEvidence','conditionalPredictions','conditionalMemory','rawPredictions'):
            assert a['context'][key]==ctx[key]
        assert 'actionLawSource' not in a['context']
        if rule and not train:
            assert ctx['acquisitionRule']==config['acquisitionRule']
            assert ctx['nextTaskAt'] == (start+3000 if i<23 else None)
            assert ctx['remainingTasks'] == 24-i
        assert ctx['baselineDigests'] == digests(base) and ctx['conditionalMemory'] == memory
        assert q['context']['parentDecisionId'] == a['context']['priorDecisionId'] == p['id']
        assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
        assert a['context']['informationDecisionId'] == q['id']
        check(ctx['conditionalEvidence'], dict(**memory, arms=serialize(version(arm),masses), tick=tick, taskAt=clock, observed=observed))
        n = 0 if reset else 8 if frozen else i
        raw = {s:(1+n)/(2+n) for s in SCOPES}
        assert ctx['windowForecast']['samples'] == {s:n for s in SCOPES}
        assert ctx['rawPredictions'] == raw
        cond = {s: forecast(project(m) if frozen else m) for s,m in masses.items()}
        evidence=review(state['records'][:i],REVIEWS.get(arm),case['values'],cond,raw)
        decision=derive_suffix(arm,case,i,trace['state']['records'][:i],cond,raw,origin,refActions)
        for d in (p,a):
            if decision is None:assert 'suffix' not in d['context']
            else:
                assert decision['applied'] is d['context']['suffix']['applied']
                check(d['context']['suffix'],decision)
        for receipt in (p,a):
            if evidence is None:
                assert 'readReview' not in receipt['context']
            else:
                check(receipt['context']['readReview'],evidence)
        check(ctx['conditionalPredictions'], cond)
        assert 'temporalPlan' not in q['context']
        for d in (p,a):
            assert 'temporalGoal' not in d['context'] and 'jointGoal' not in d['context']
        check(p['predictions'], {s:raw[s]*cond[s] for s in SCOPES})
        # Original binary64 values decide ties. Check forecasts above with
        # independent matrix algebra before using this captured rounding.
        nets = {s:10*x-.2-.1-1-.4-.5*(1-x) for s,x in p['predictions'].items()}
        check(ctx['expectedNetValue'], nets)
        best=decision['protectedPreferred'] if decision and not decision['applied'] else max(SCOPES,key=nets.get)
        action(p, case['draws'][i][0], best, 'prior')
        assert ('stopping' in q['context'])==bool(arm=='responsive' and not train and reads)
        assert 'jointPlan' not in q['context']
        assert 'futureLabel' not in q['context']
        available=not train and reads>0
        assert ('referencePlan' in q['context'])==(arm=='guard' and available)
        assert ('auditOffer' in q['context'])==(arm in AUDITS and available)
        assert ('randomization' in q['context'])==(arm=='lottery' and available)
        if arm in AUDITS and available:
            selected,gain=audit_quote(p,q,case,i,state['records'][i-1],arm)
        elif reference and available:
            selected,gain=quote(p,q,masses,n,arm,miss)
        elif arm=='responsive' and not train and reads:
            selected,gain=buy(p,q,masses,n,arm)
        else:
            selected,gain=acquisition(p,policy,reads,False,history,q,24-i)
        if not frozen and reads:
            history.append((q['id'], gain))
        files = revision(i+1, case['values'][i])
        assert r['observation']['files'] == files and r['observation']['at'] == end
        truth = {s: 0 <= json.loads(b64decode(files[s]))['value'] <= 1000 and base[s] != files[s] for s in SCOPES}
        paid = selected != 'none'
        assert r['information']['attempts'] == int(paid) and r['information']['policy'] == policy
        final, labels = dict(p['predictions']), {}
        observation = r['information'].get('observation')
        if paid:
            queries.append(i-8)
            reads -= 1
            scope = selected[8:]
            op = r['information']['operationId']
            assert json.loads(verify(op, task, q['id'], end, 'effect-confirmed', True)) == observation
            inspected = dict(scope=scope, digest=digests(files)[scope], at=end, qualifies=truth[scope])
            assert observation == dict(version='file-inspection.v1', taskId=task, decisionId=q['id'],
                operationId=op, bytes=files[scope], **inspected)
            assert a['context']['observedRevision'] == inspected
            final[scope] = int(truth[scope])
            labels[scope] = 'verified-observation'
            best = max(SCOPES, key=final.get)
        else:
            assert observation is None and a['context']['observedRevision'] is None
        check(a['predictions'],final)
        check(a['context']['expectedNetValue'],{s:10.5*x-2.2-.4*paid for s,x in final.items()})
        chosen = action(a, case['draws'][i][1], best, 'action')
        control=chosen
        if reference and paid:
            origin=i
            control=SCOPES[int(case['draws'][i][1]>=int(p['behaviorProbabilities']['s0']*GRID))]
            assert a['context']['referenceAction']==dict(version='coupled-action.v1',
                scope=control,priorId=p['id'],rule=rule)
            assert chosen==control or (scope==control and not truth[scope])
        else:
            assert 'referenceAction' not in a['context']
        refActions.append(control)
        if paid and not reference:
            ref=SCOPES[int(case['draws'][i][1]>=int(p['behaviorProbabilities']['s0']*GRID))]
            assert a['context']['response']==dict(version='same-draw-response.v1',priorId=p['id'],
                reference=ref,redirected=ref!=chosen,inspected=selected[8:])
            assert int(truth[chosen])>=int(truth[ref])
        else:
            assert 'response' not in a['context']
        if not truth[chosen] and miss is None:miss=a['id']
        ok=truth[chosen]
        op = r['operationId']
        manifest = verify(op, task, a['id'], end, 'goal-verified' if ok else 'tool-completed')
        assert manifest == r['observation']['artifact']
        assert json.loads(manifest) == dict(version='valid-config-change.v1', taskId=task, decisionId=a['id'],
            operationId=op, scope=chosen, digest=digests(files)[chosen])
        v = r['verdict']
        assert v['goalAchieved'] is ok and v['accepted'] == truth and v['conditionalEligible']
        assert v['status'] == ('goal-achieved' if ok else 'goal-not-achieved')
        if not train:
            choices.append(int(chosen[-1]))
            if not ok:
                misses.append(i-8)
        labels[chosen] = 'verified-goal'
        if not frozen:
            for scope, kind in labels.items():
                shuffled = phase=='eval' and mode=='shuffled'
                target = SCOPES[1-SCOPES.index(scope)] if shuffled else scope
                y = truth[scope]
                if not reference or target==control:
                    masses[target] = condition(masses[target],int(y))
                    observed[target] = y
                did = p['id']+'/conditional-goal/'+target
                events.append(dict(taskId='decision:'+did, decisionId=did, success=y,
                    forecastP=ctx['conditionalPredictions'][target], at=end,
                    taskContext='file-goal-given-change', source='direct',
                    evidenceKind='synthetic-feedback' if shuffled else kind,
                    contributors=[dict(agentId='model:'+target, success=y, tokens=0)]))
        base = files
        meter = trace['meters'][i]
        assert all(isfinite(meter[k]) and meter[k] >= last[k] for k in last)
        cpu = (meter['user']-last['user']+meter['system']-last['system'])/1000
        wall = meter['wall']-last['wall']
        last = meter
        work = (costs['plan'] + costs['logicalWait'] + costs['action'] + costs['verify'] +
                costs['miss']*(not ok) + costs['read']*paid)
        charge = work + cpu*costs['cpuMs'] + wall*costs['wallMs']
        check(v['costs']['total'], work)
        check(v['netValue'], costs['success']*ok-work)
        totals[phase].update(dict(actions=1, hits=int(ok), reads=int(paid), cpuMs=cpu, wallMs=wall,
            credits=charge, net=costs['success']*ok-charge, logicalNet=costs['success']*ok-work,
            brier=(final[chosen]-int(ok))**2,
            priorBrier=sum((p['predictions'][s]-truth[s])**2 for s in SCOPES)/2))
    assert len(used) == len(trace['artifacts'])
    check_learning(state['learner']['plasticity'], events)
    assert all(isinstance(v,dict) for v in state['learner']['conditionalMemory']['arms'].values())
    check(state['learner']['conditionalMemory'], dict(**memory, tick=tick, taskAt=clock, arms=serialize(version(arm),masses), observed=observed))
    for k, cap in spec['budget'].items():
        assert totals['train'][k] + totals['eval'][k] <= cap, (k, cap)
    return dict(**totals, misses=misses, queries=queries, choices=choices)
def training():
    from inputs import materialize
    spec=protocol()
    data=(HERE/'archive.json').read_bytes()
    assert sha(data)==ARCHIVE
    trace=json.loads(data)
    assert trace==materialize(True)
    assert len(trace['cases'])==len(list((HERE/'training').glob('*')))==180
    rows=[]
    for c in trace['cases']:
        with gzip.open(HERE/'training'/(c['key']+'-lottery.json.gz')) as f:t=json.load(f)
        assert 'transform' not in t
        stats=score(spec,c,'lottery',t,archive=True)
        assert len(stats['queries'])<=1
        if not stats['queries']:continue
        at=stats['queries'][0]+8
        r=t['state']['records'][at]
        j=r['information']['observation']['scope']
        ref=r['decision']['context']['referenceAction']['scope']
        chosen=r['decision']['chosenModel']
        # Verify the matched-draw contrast directly from the fixed task,
        # then retain only the paid, independently checkable result.
        valid=[0<=z<=1000 for z in c['values'][at]]
        hit=int(valid[SCOPES.index(chosen)])-int(valid[SCOPES.index(ref)])
        assert hit in (0,1)
        assert hit==int(chosen!=ref and r['verdict']['goalAchieved'])
        cell=r['information']['decision']['context']['auditOffer']['cell']
        rows.append(dict(key=c['key'],window=at,cell=cell,hit=hit))
    return rows

def fit():
    rows=training()
    paid=json.loads((HERE/'paid.json').read_bytes())
    assert len(rows)==len(paid)
    weights={}
    for r,e in zip(rows,paid,strict=True):
        i=r['window']
        reach=1.
        for j in range(8,i):reach*=1-(GRID//(25-j))/GRID
        mass=reach*((GRID//(25-i))/GRID)
        assert e==dict(**r,marginal=mass)
        weights[r['key']]=1/mass
    n=len(rows)
    mean=(1+sum(r['hit'] for r in rows))/(n+2)
    table=[]
    for k in CELLS:
        ix=[j for j,r in enumerate(rows) if r['cell']==k]
        success=sum(rows[j]['hit'] for j in ix)
        alternate=sum(rows[(j+1)%n]['hit'] for j in ix)
        w=0.
        for j in ix:w+=weights[rows[j]['key']]
        check(w,sum(weights[rows[j]['key']] for j in ix))
        table.append(dict(cell=k,count=len(ix),wins=success,rotated=alternate,weight=w,
            learned=(success+4*mean)/(len(ix)+4),permuted=(alternate+4*mean)/(len(ix)+4)))
    model=dict(n=n,pooled=mean,table=table)
    file=json.loads((HERE/'model.json').read_bytes())
    digest=file.pop('digest')
    assert file==model
    canonical=json.dumps(model,separators=(',',':'))
    assert digest==sha(canonical.encode())
    return dict(digest=digest,**model)

from functools import lru_cache

@lru_cache(1)
def weights():
    return json.loads((HERE/'model.json').read_bytes())

def price(offer,arm,h,now,p,j,alt):
    model=weights()
    table=model['table']
    variant='permuted' if arm=='permuted' else 'learned'
    row=next(r for r in table if r['cell']==offer['cell'])
    # Independent Bellman evaluation by integrating the tail above the
    # continuation value. No file outcome from this task is used.
    w=sum(x['weight'] for x in table)
    wait=0.
    for _ in range(h-1):
        wait+=sum(r['weight']*max(0.,10.5*r[variant]-.4-wait) for r in table)/w
    upper=(19*GRID//20-GRID//20)/GRID*min(1-p['predictions'][j],p['predictions'][alt])
    forecast=min(row[variant],upper)
    gain=10.5*forecast-.4
    assert 0<=now+forecast<=1.
    offer.update(forecast=forecast,upper=upper,buyGain=gain,waitOption=wait,modelDigest=model['digest'],
        rawForecast=row[variant],samples=row['count'],variant=variant,reason='buy' if gain>wait+1e-12 else 'wait',
        suffixWindows=0 if arm=='timing' else 4)
    return forecast,gain-wait

def load_cases():
    from inputs import materialize,development
    spec=protocol()
    data=(HERE/'inputs.json').read_bytes()
    assert sha(data)==INPUTS and json.loads(data)==materialize(False)
    arms=[spec['candidate'],*spec['controls']]
    assert len(set(arms))==len(arms)==11
    cases=[]
    for archive,days,group in [(True,development(),spec['archive']),(False,observations(spec['source']),spec['cases'])]:
        assert len(days)==(480 if archive else 160) and len(group)==(180 if archive else 15)
        assert [r['day'] for r in days]==sorted({r['day'] for r in days})
        assert all((r['day']<'2026-01-01')==archive for r in days)
        for pos,c in enumerate(group):
            assert len(c['draws'])==24 and all(len(ds)==3 and all(type(x) is int and 0<=x<GRID for x in ds) for ds in c['draws'])
            j=pos//4 if archive else pos
            assert c['block']==j//3 and c['pair']==[[0,1],[0,2],[1,2]][j%3] and c['scale']=='median'
            if archive:assert c['order']==pos//2%2 and c['repeat']==pos%2
            values=series(c,days)
            start=c['block']*32
            for i,k in enumerate(c['pair']):
                scale=sorted(d['values'][k] for d in days[start:start+8])
                assert [row[i] for row in values]==[2000*d['values'][k]//(scale[3]+scale[4]) for d in days[start+8:start+32]]
            if not archive:cases.append(dict(**c,values=values))
    assert len(set(c['key'] for c in spec['archive']+spec['cases']))==195
    return spec,cases,arms


def compare(runs,rows):
    records={a:t['state']['records'] for a,t in runs.items()}
    base=records['passive']
    def action(r):return r['decision']['chosenModel']
    def hit(r):return int(r['verdict']['goalAchieved'])
    def query(r):return r['information']['decision']['chosenModel']
    def lift(a,b):return [hit(r)-hit(s) for r,s in zip(a[8:],b[8:],strict=True)]
    assert rows['learned']['queries']==rows['timing']['queries']
    for g,t in zip(records['learned'],records['timing'],strict=True):
        assert query(g)==query(t)
        if 'suffix' not in g['decision']['context']:assert action(g)==action(t)
    results={}
    for a in ['timing','lottery','guard','learned','permuted']:
        tape=records[a]
        delta=lift(tape,base)
        at=rows[a]['queries']
        assert len(at)<=1
        saved=delta[at[0]] if at else 0
        assert saved in (0,1)
        suffix=sum(delta)-saved
        for i,r in enumerate(tape[8:]):
            if i not in at and (i<12 or not saved or a in ('timing','lottery') or i<=at[0]):
                assert action(r)==action(base[i+8])
            if i in at:assert r['decision']['context']['referenceAction']['scope']==action(base[i+8])
            assert sum(delta[:i+1])>=0
        check(rows[a]['eval']['logicalNet']-rows['passive']['eval']['logicalNet'],10.5*sum(delta)-.4*len(at))
        results[a]=dict(at=at,immediate=saved,later=suffix,delta=delta)
    assert results['timing']['later']==results['lottery']['later']==0
    assert results['learned']['later']==sum(lift(records['learned'],records['timing']))
    return results


def grade_case(args):
    folder,spec,case,arms,record=args
    swapped=folder.name=='mirror'
    if swapped:case={**case,'values':[pair[::-1] for pair in case['values']]}
    if record:
        import time
        for _ in range(900):
            if all((folder/(case['key']+'-'+a+'.json.gz')).is_file() for a in arms):break
            time.sleep(1)
    rows, runs = {}, {}
    for a in arms:
        try:
            with gzip.open(folder/(case['key']+'-'+a+'.json.gz')) as f:
                runs[a] = json.load(f)
            assert runs[a].get('transform')==('swap-columns.v1' if swapped else None)
            rows[a] = score(spec,case,a,runs[a])
        except Exception:
            print('error scoring',case['key'],a,file=sys.stderr)
            raise
    assert all(row['train']['reads']==0 for row in rows.values())
    for a in arms:
        for b in arms:
            if version(a)==version(b):
                assert rows[a]['train']['hits']==rows[b]['train']['hits']
    pairs=compare(runs,rows)
    # Match entire training histories, not only their aggregate number of goals.
    for a in arms:
        for i,(r,b) in enumerate(zip(runs[a]['state']['records'][:8],runs['guard']['state']['records'][:8],strict=True)):
            for key in ('predictions','behaviorProbabilities','chosenModel'):
                assert r['decision'][key]==b['decision'][key]
            assert r['verdict']['goalAchieved']==b['verdict']['goalAchieved']
    return dict(key=case['key'],swapped=swapped,cohort=case['cohort'],block=case.get('block'),arms=rows,pairs=pairs)


def grade(folder):
    from concurrent.futures import ProcessPoolExecutor
    spec,cases,arms=load_cases()
    model=fit()
    record=sys.argv[1:]==['--record']
    paths=[]
    with ProcessPoolExecutor(max_workers=3) as pool:
        for row in pool.map(grade_case,[(root,spec,c,arms,record) for root in [folder,HERE/'mirror'] for c in cases]):
            paths.append(row)
            if record:print(len(paths),flush=True)
    for root in [folder,HERE/'mirror']:
        assert len(list(root.glob('*')))==len(cases)*len(arms)
    def combine(data):
        scores={a:aggregate([r['arms'][a] for r in data],'eval') for a in arms}
        net={a:round(scores['learned']['net']-scores[a]['net'],6) for a in arms}
        decomposition={a:{k:sum(r['pairs'][a][k] for r in data) for k in ('immediate','later')}
                       for a in ['learned','permuted','timing','guard','lottery']}
        return dict(arms=scores,netAgainst=net,components=decomposition)
    primary=combine(paths)
    leave=[combine([p for p in paths if p['block']!=b]) for b in range(5)]
    orders=[combine([p for p in paths if p['swapped']==swap]) for swap in [False,True]]
    net=primary['netAgainst']
    ok=min(net[a] for a in ('guard','lottery','permuted','passive','static','responsive'))>0 and all(
        primary['arms']['learned']['hits']>primary['arms'][a]['hits'] for a in ('guard','permuted'))
    print(primary['components'],primary['netAgainst'],ok,flush=True)
    return dict(protocol=PROTOCOL,inputs=INPUTS,passesPrimary=ok,promotion=False,training=model,
        primary=primary,orders=orders,omitBlock=leave,paths=paths,
        prefixShortfalls=0,offlineEvaluation='use support.py for conditional read support and precision checks')

if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    result = grade(HERE/'traces')
    path = HERE/'scores.json'
    if sys.argv[1:] == ['--record']:
        with path.open('x',encoding='utf8') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes()) == result
        binding = json.loads((HERE/'binding.json').read_bytes())
        assert all(f.relative_to(REPO).as_posix() in binding for f in HERE.rglob('*')
                   if f.is_file() and f.name != 'binding.json' and '__pycache__' not in f.parts)
        for rel,digest in binding.items():
            assert sha((REPO/rel).read_bytes()) == digest, rel
