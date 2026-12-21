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
INPUTS = '6524e5741ff9dc409c6e8a04e73e7dfa6f4f4651a715ba7d39c3fc944e90bd22'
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


REVIEWS={'responsive':'audited-read.v1'}
REFERENCE={'guard':'reference-viable.v1','free':'viable-free.v1','legacy':'reference-suffix.v1','reference':'reference-ungated.v1'}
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
    if arm!='reference':
        plan.update(consumer=rule,quotePolicy=REFERENCE['reference'],condition='verified-rescue',
                    suffixWindows=2 if arm=='legacy' else 4,guard=arm!='free')
        assert q['context']['referencePlan']['guard'] is (arm!='free')
        assert q['context']['assumption']==('reference-only quote; extra feedback restricted to last two decisions after a verified rescue' if arm=='legacy' else 'reference-only quote; last four decisions after a verified rescue, timely exogenous revisions and shared action draws')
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
    if arm not in ('guard','free','legacy') or origin is None or t<(22 if arm=='legacy' else 20):return
    r=records[origin]
    actual=r['decision']['chosenModel']
    ref=refActions[origin]
    if ref==actual or not r['verdict']['goalAchieved']:return
    assert r['information']['observation']['qualifies'] is False
    # Replay only acquired feedback. For the protection branch deliberately
    # discard both actual penultimate labels, insert one possible success.
    def probs(extra=False,protect=None):
        states={s:project(initial) for s in SCOPES}
        for i in range(t):
            seen={refActions[i]}
            if i==origin and extra:seen.add(actual)
            if i==22 and protect:
                labels={protect:1}
            else:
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
    if arm=='guard':
        from game import audit
        proof=audit(records,case,origin,t,refActions)
        out['viability']=proof
        if out['extraPreferred'] not in proof['safe']:
            preferred,=proof['safe']
            out.update(reason='protect',applied=False,protectedPreferred=preferred)
    if t==23 and arm=='legacy' and origin<22:
        pen=records[22]
        out['priorDecisionId']=pen['priorDecision']['id']
        prev=pen['priorDecision']['context']['suffix']['referencePreferred']
        cut=(19 if prev=='s0' else 1)*GRID//20
        shadow=SCOPES[int(case['draws'][22][1]>=cut)]
        if shadow!=refActions[22] and not pen['verdict']['goalAchieved']:
            out.update(reason='protect',assumedSuccess=shadow,applied=False,protectedPreferred=rank(probs(protect=shadow)))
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


def score(spec, case, arm, trace):
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == INPUTS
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
        suffix+='/'+version(arm)+'/half-life.8'
        suffix+='/epsilon-uniform-48.v1/action-entropy.common-draws'
        acquisition_version='/'+rule if rule else ''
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
        assert ('referencePlan' in q['context'])==bool(reference and not train and reads)
        if reference and not train and reads:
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
def load_cases():
    spec=protocol()
    inputs=(HERE/'inputs.json').read_bytes()
    assert sha(inputs)==INPUTS
    arms=[spec['candidate'],*spec['controls']]
    assert len(arms)==10 and len(spec['cases'])==57
    days=observations(spec['source'])
    assert len(days)==160
    assert [r['day'] for r in days]==sorted({r['day'] for r in days})
    assert all('2026-01-01'<=r['day']<=spec['source']['until'] for r in days)
    cases=[]
    for pos,c in enumerate(spec['cases']):
        assert len(c['draws'])==24 and all(len(pair)==2 and all(type(x) is int and 0<=x<GRID for x in pair) for pair in c['draws'])
        assert c['draws']==spec['cases'][pos-pos%3]['draws']
        vals=series(c,days)
        if pos<45:
            assert c['block']==pos//9 and c['pair']==[[0,1],[0,2],[1,2]][pos//3%3]
            assert c['scale']==['median','lower','upper'][pos%3] and c['cohort']=='timeout-'+c['scale']
            # Independent integer projection using order statistics.
            start=c['block']*32
            for j,k in enumerate(c['pair']):
                x=sorted(d['values'][k] for d in days[start:start+8])
                a={'lower':1,'median':3,'upper':5}[c['scale']]
                assert [v[j] for v in vals]==[2000*d['values'][k]//(x[a]+x[a+1]) for d in days[start+8:start+32]]
        else:
            k=pos-45
            assert c['cohort']=='synthetic-'+['persist','reverse','absent'][k%3]
            assert vals==[[42 if t>=8 and k%3!=2 and j==((k//3%2)^int(k%3==1 and t>=22)) else -1 for j in range(2)] for t in range(24)]
        cases.append({**c,'values':vals})
    assert len({c['key'] for c in cases})==len(cases)
    assert json.loads(inputs)==dict(protocol=PROTOCOL,arms=arms,train=8,evaluate=16,budget=spec['budget'],
        cases=[{k:c[k] for k in ('key','draws','values')} for c in cases])
    return spec,cases,arms


def pair(runs,rows):
    a,b,c,d,old=[runs[k]['state']['records'] for k in ('guard','free','reference','passive','legacy')]
    def act(x):return x['decision']['chosenModel']
    def hit(x):return int(x['verdict']['goalAchieved'])
    def info(x):return x['information']['decision']['chosenModel']
    def extra(x):return x['decision']['context'].get('suffix')
    def lift(x,y):return [hit(m)-hit(n) for m,n in zip(x[8:],y[8:],strict=True)]
    bought=rows['reference']['queries']
    assert bought==rows['guard']['queries']==rows['free']['queries']==rows['legacy']['queries'] and len(bought)<=1
    at=bought[0] if bought else None
    rescue=protected=changes=freeChanges=exposures=earlyChanges=0
    margin=0
    for i,(g,f,r,p,l) in enumerate(zip(a,b,c,d,old,strict=True)):
        assert info(g)==info(f)==info(r)==info(l)
        if i<22:assert act(l)==act(r)
        if i<20 or not rescue:assert act(g)==act(f)==act(r)
        if extra(g):
            assert i>=20 and rescue
            exposures+=1
            certificate=extra(g)['viability']
            assert 0<=certificate['minimum']<=margin<=certificate['maximum']
            protected+=extra(g)['reason']=='protect'
        if i>=8:
            changes+=act(g)!=act(r)
            freeChanges+=act(f)!=act(r)
            earlyChanges+=i<22 and act(g)!=act(r)
        if at is not None and i==at+8:
            assert act(g)==act(f)==act(r)==act(l)
            assert hit(r)>=hit(p)
            rescue=hit(r)-hit(p)
        else:
            assert act(r)==act(p)
        check(r['priorDecision']['predictions'],p['priorDecision']['predictions'])
        margin+=hit(g)-hit(p)
        assert margin>=0
    assert sum(lift(c,d))==rescue
    assert sum(lift(a,c))==sum(lift(a,d))-rescue
    for k,tape in [('guard',a),('free',b),('reference',c),('legacy',old)]:
        check(rows[k]['eval']['logicalNet']-rows['passive']['eval']['logicalNet'],
            10.5*sum(lift(tape,d))-.4*len(bought))
    return dict(at=at,rescue=rescue,protected=protected,changes=changes,freeChanges=freeChanges,
        earlyChanges=earlyChanges,legacyLift=sum(lift(a,old)),
        exposures=exposures,later=sum(lift(a,c)),freeLater=sum(lift(b,c)),delta=lift(a,d),freeDelta=lift(b,d),
        responsiveDelta=lift(runs['responsive']['state']['records'],d))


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
    pairs=pair(runs,rows)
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
    record=sys.argv[1:]==['--record']
    paths=[]
    with ProcessPoolExecutor(max_workers=3) as pool:
        for row in pool.map(grade_case,[(root,spec,c,arms,record) for root in [folder,HERE/'mirror'] for c in cases]):
            paths.append(row)
            if record:print(len(paths),row['pairs'],flush=True)
    for root in [folder,HERE/'mirror']:
        assert len(list(root.glob('*')))==len(cases)*len(arms)
    groups={}
    for group in sorted({r['cohort'] for r in paths}):
        data=[r for r in paths if r['cohort']==group]
        scores={a:aggregate([r['arms'][a] for r in data],'eval') for a in arms}
        contrasts={a:round(scores['guard']['net']-scores[a]['net'],6) for a in arms}
        counts={k:sum(r['pairs'][k] for r in data) for k in ['rescue','changes','freeChanges','earlyChanges','legacyLift','exposures','protected','later','freeLater']}
        losses={k:sum(sum(r['pairs'][k])<0 for r in data) for k in ['delta','freeDelta','responsiveDelta']}
        leave=[]
        if group.startswith('timeout-'):
            for b in range(5):
                other=[p for p in data if p['block']!=b]
                assert len(other)==24
                leave.append({a:sum(p['arms']['guard']['eval']['net']-p['arms'][a]['eval']['net'] for p in other)
                              for a in ['passive','reference','legacy','static','responsive','reset']})
        orders={str(k):{a:aggregate([r['arms'][a] for r in data if r['swapped']==k],'eval') for a in arms} for k in (False,True)}
        groups[group]=dict(arms=scores,orders=orders,counts=counts,netAgainst=contrasts,goalShortfalls=losses,omitBlock=leave)
        print(group,counts,contrasts,losses,flush=True)
    primary=groups['timeout-median']
    ok=(min(primary['counts']['later'],primary['counts']['legacyLift'])>0 and not primary['goalShortfalls']['delta'] and
        min(primary['netAgainst'][a] for a in ('passive','static','responsive'))>0)
    return dict(protocol=PROTOCOL,inputs=INPUTS,passesPrimary=ok,promotion=False,cohorts=groups,paths=paths,
        offlineEvaluation='unidentified for alternative inspection policies; deterministic behavior lacks support')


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
