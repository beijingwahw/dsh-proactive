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
INPUTS = '6218e5319673e2b6cbf49e468cd31785dc6c6e06fdf0bedf5b1ff1f97c0d7ff1'
original_path=sys.path.copy()
sys.path.append(str(HERE.parent/'phase3-batch111'))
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


import margin
from fit import learn, module, RUNTIME
from inputs import materialize
MODEL=learn()
POLICY=dict.fromkeys(['active','passive','masked','frozen','reset','shuffled'],'margin-probe.v1')
POLICY.update(first='margin-first.v1',binary='margin-binary.v1',active='margin-response.v1',masked='margin-response.v1',immediate='margin-immediate.v1',omit='margin-immediate.v1')
MASKED=['masked','omit']
RESP=['active','masked','immediate','omit']
OFF=['passive','frozen','reset','shuffled','static']


def describe(hist,i,arm,mode,sources):
    binary=arm=='binary'
    counts=[[0]*(2 if binary else 4) for _ in SCOPES]
    for j,seq in enumerate(hist):
        for t,v in seq:
            assert t<i and v>=0
            bin=int(v>1000) if binary else margin.bin_of(v)
            counts[j][bin]+=1
    z=tuple(margin.posterior(c,binary) for c in counts)
    return dict(version='margin-goal.v1',modelDigest=MODEL['digest'],tick=i,binary=binary,mode=mode,
                counts=counts,posterior=list(z),preferred=SCOPES[margin.select(z)],sources=list(sources)),[margin.predict(a) for a in z]


def response_offer(q,arm,model,i):
    import stop
    short=arm in ('immediate','omit')
    h=24-i
    m=stop.plan(tuple(model['posterior']),h,short)
    expected=dict(version=POLICY[arm],modelDigest=MODEL['digest'],remainingTasks=h,horizon=1 if short else h,
        **{k:m[k] for k in ('now','wait','base','immediate','purchase')},currentActionLocked=False,
        consumer='action-only-feedback.v1' if arm in MASKED else 'verified-margin.v1',
        gridIntervals=64,terminal=h==1,returnBoundClaimed=False)
    plan=q['context']['temporalPlan']
    check(plan,expected)
    assert all(plan[k] is expected[k] for k in ('terminal','currentActionLocked','returnBoundClaimed'))
    keys=['none','inspect:s0','inspect:s1']
    pick=keys[m['selected']+1] if m['selected'] is not None else 'none'
    assert q['candidates']==keys and q['chosenModel']==pick
    assert q['behaviorProbabilities']=={k:int(pick==k) for k in keys}
    check(q['predictions'],dict(zip(keys,[m['now'],*m['immediate']])))
    check(q['context']['predictedGain'],dict(zip(keys,[0.,*m['gains']])))
    return pick,max(0.,*m['gains'])


def verify_offer(q,arm,model,i,prob):
    if arm in RESP:return response_offer(q,arm,model,i)
    long=arm in ('long','longmasked')
    z=tuple(model['posterior'])
    h=24-i
    effects=([[x] for x in margin.future(z,h)] if h>1 else [[],[]]) if long else margin.offer(z,h,arm=='binary')
    plan=dict(version=POLICY[arm],modelDigest=MODEL['digest'],horizon=h-1 if long else min(2,h-1),
        remainingTasks=h,byScope=effects,currentActionLocked=True,gridIntervals=64 if long else None,
        terminal=h==1,returnBoundClaimed=False,consumer='action-only-feedback.v1' if arm in MASKED else 'verified-margin.v1')
    check(q['context']['temporalPlan'],plan)
    for k in ('currentActionLocked','terminal','returnBoundClaimed'):
        assert q['context']['temporalPlan'][k] is plan[k]
    gains=[10.5*sum(s)-.4 for s in effects]
    j=int(gains[1]>gains[0]+1e-12)
    keys=['none','inspect:s0','inspect:s1']
    if arm=='first':chosen=keys[2-margin.select(z)] if i==8 else 'none'
    else:chosen=keys[j+1] if gains[j]>1e-12 else 'none'
    check(q['context']['predictedGain'],dict(zip(keys,[0.,*gains])))
    law=margin.action_law(margin.select(z))
    check(q['predictions'],dict.fromkeys(keys,sum(a*b for a,b in zip(law,prob))))
    assert q['candidates']==keys and q['chosenModel']==chosen
    assert q['behaviorProbabilities']=={k:int(k==chosen) for k in keys}
    return chosen,max(0.,*gains)

def score(spec, case, arm, trace):
    assert arm in POLICY or arm=='static'
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == INPUTS
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith(('v24.','v22.'))
    state = trace['state']
    mode = arm if arm in ('static','frozen','reset','shuffled') else 'full'
    rule=POLICY.get(arm)
    timed=arm in POLICY
    locked=timed and arm not in RESP
    hist=[[],[]]
    info='none' if arm in OFF else 'value'
    sources=[]
    memory = dict(version=version(arm), halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=1,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    if arm in MASKED:
        config['informationLearning']='action-only-feedback.v1'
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
        if arm in MASKED:
            suffix+='/action-only-feedback.v1'
        suffix+='/epsilon-uniform-48.v1/action-entropy.common-draws'
        acquisition_version='/'+rule+'/margin-model.'+MODEL['digest'] if rule else ''
        acting_mode='full' if train else mode
        action_version=acquisition_version+('/no-read.v1' if rule and arm in OFF else '')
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
        if locked and not train:
            assert a['context']['actionLawSource']==p['id']
            assert a['behaviorProbabilities']==p['behaviorProbabilities']
        else:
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
        assert all('readReview' not in d['context'] and 'suffix' not in d['context'] for d in (p,a))
        check(ctx['conditionalPredictions'], cond)
        direct=bool(rule and not train)
        assert ('temporalPlan' in q['context'])==bool(timed and not train and reads and policy=='value')
        for d in (p,a):
            assert ('temporalGoal' in d['context'])==(timed and not train)
            assert 'jointGoal' not in d['context']
        if timed and not train:
            expected='locked action, independent latent classes, stable verified measurements, no further reads'
            if arm in RESP:expected='responsive action, independent latent classes, stable measurements, greedy continuation, one read'
            assert q['context']['assumption']==(expected if reads and policy=='value' else 'temporal forecasts, no read available under this policy or allowance')
            model,prob=describe(hist,i,arm,mode,sources)
            best=model['preferred']
            for d in (p,a):
                assert d['context']['predictionComposition']=='temporal-goal-direct.v1'
                check(d['context']['temporalGoal'],model)
                assert d['context']['temporalGoal']['binary'] is model['binary']
            check(p['predictions'],dict(zip(SCOPES,prob)))
        else:
            assert all('jointGoal' not in d['context'] for d in (p,a))
            check(p['predictions'], {s:raw[s]*cond[s] for s in SCOPES})
        # Original binary64 values decide ties. Check forecasts above with
        # independent matrix algebra before using this captured rounding.
        nets = {s:10*x-.2-.1-1-.4-.5*(1-x) for s,x in p['predictions'].items()}
        check(ctx['expectedNetValue'], nets)
        if not direct:
            best = max(SCOPES, key=nets.get)
        action(p, case['draws'][i][0], best, 'prior')
        assert all(k not in q['context'] for k in ('stopping','jointPlan','futureLabel','referencePlan','randomization','auditOffer'))
        if rule and not train and reads and policy=='value':
            selected,gain=verify_offer(q,arm,model,i,prob)
        else:
            selected,gain=acquisition(p,policy,0 if direct else reads,False,history,q,24-i)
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
            if arm not in MASKED:
                labels[scope] = 'verified-observation'
            if not locked:
                best = max(SCOPES, key=final.get)
        else:
            assert observation is None and a['context']['observedRevision'] is None
        check(a['predictions'],final)
        check(a['context']['expectedNetValue'],{s:10.5*x-2.2-.4*paid for s,x in final.items()})
        chosen = action(a, case['draws'][i][1], best, 'action')
        assert 'referenceAction' not in a['context']
        if paid:
            ref=SCOPES[int(case['draws'][i][1]>=int(p['behaviorProbabilities']['s0']*GRID))]
            assert a['context']['response']==dict(version='same-draw-response.v1',priorId=p['id'],
                reference=ref,redirected=ref!=chosen,inspected=selected[8:])
            assert int(truth[chosen])>=int(truth[ref])
        else:
            assert 'response' not in a['context']
        if not frozen and mode!='reset':
            if paid and scope!=chosen and arm not in MASKED:
                sources.append(q['id'])
                k=SCOPES.index(scope)
                hist[k].append((i,case['values'][i][k]))
            sources.append(a['id'])
            k=SCOPES.index(chosen)
            target=1-k if mode=='shuffled' and not train else k
            hist[target].append((i,case['values'][i][k]))
        ok=truth[chosen]
        op = r['operationId']
        manifest = verify(op, task, a['id'], end, 'goal-verified' if ok else 'tool-completed')
        assert manifest == r['observation']['artifact']
        assert json.loads(manifest) == dict(version='valid-config-change.v1', taskId=task, decisionId=a['id'],
            operationId=op, scope=chosen, digest=digests(files)[chosen])
        v = r['verdict']
        assert v['goalAchieved'] is ok and v['accepted'] == truth and v['conditionalEligible']
        assert v['changed']==dict.fromkeys(SCOPES,True)
        assert v['reason']==('verified-valid-configuration-change' if ok else 'configuration-schema-invalid')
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


def response(spec,case,t):
    import response
    return response.score(spec,case,'responsive',t)


def load_cases():
    spec=protocol()
    data=(HERE/'inputs.json').read_bytes()
    assert sha(data)==INPUTS and json.loads(data)==materialize()
    assert MODEL==spec['model']==json.loads((HERE/'model.json').read_bytes())
    assert RUNTIME.read_text()==module(MODEL)
    original=HERE.parent/'phase3-batch120/model.json'
    assert sha(original.read_bytes())=='c7eea5c07ce41acf9a77e15d6625ef1bebc4f450f5295aa4a1e0f3f34b6886dc'
    inputs=json.loads(data)
    assert len(set(inputs['arms']))==12
    return spec,inputs['cases'],inputs['arms']


def grade_case(args):
    spec,c,meta,arms=args
    scores={}
    records={}
    def hit(r):return int(r['verdict']['goalAchieved'])
    def sign(r):return (r['decision']['chosenModel'],hit(r),r['priorDecision']['predictions'],
                        r['decision']['behaviorProbabilities'])
    for a in arms:
        with gzip.open(HERE/'traces'/(c['key']+'-'+a+'.json.gz')) as f:t=json.load(f)
        assert t['arm']==a and t['key']==c['key'] and 'transform' not in t
        try:
            scores[a]=response(spec,c,t) if a=='responsive' else score(spec,c,a,t)
        except Exception:
            print(c['key'],a,flush=True)
            raise
        records[a]=t['state']['records']
        assert scores[a]['train']['reads']==0
        assert list(map(sign,records[a][:8]))==list(map(sign,records['active'][:8]))
    def delta(a,b):
        return [hit(u)-hit(v) for u,v in zip(records[a][8:],records[b][8:],strict=True)]
    pairs={}
    for a,mask in [('active','masked'),('immediate','omit'),('first',None)]:
        row=records[a]
        q=scores[a]['queries']
        assert len(q)<=1
        k=q[0]+8 if q else 24
        passive=records['passive']
        assert list(map(sign,row[:k]))==list(map(sign,passive[:k]))
        if mask:
            assert q==scores[mask]['queries']
            assert list(map(sign,row[:k+1]))==list(map(sign,records[mask][:k+1]))
            if q:
                assert row[k]['information']['decision']['chosenModel']==records[mask][k]['information']['decision']['chosenModel']
                assert row[k]['decision']['context']['response']['reference']==passive[k]['decision']['chosenModel']
        board=delta(a,'passive')
        learning=delta(a,mask) if mask else board
        immediate=board[k-8] if q else 0
        assert immediate>=0 and not any(board[:k-8]) and not any(learning[:k-7])
        if a=='first':assert immediate==0
        check(scores[a]['eval']['logicalNet']-scores['passive']['eval']['logicalNet'],10.5*sum(board)-.4*len(q))
        if mask:check(scores[a]['eval']['logicalNet']-scores[mask]['eval']['logicalNet'],10.5*sum(learning))
        changes=[i-8 for i in range(k+1,24) if row[i]['decision']['chosenModel']!=records[mask or 'passive'][i]['decision']['chosenModel']]
        extra=q and row[k]['information']['observation']['scope']!=row[k]['decision']['chosenModel']
        if not extra:assert not changes and not any(learning)
        pairs[a]=dict(acquired=q,immediate=immediate,later=sum(board)-immediate,delta=board,
          changed=changes,additionalMeasurement=bool(extra),learned=sum(learning),learning=learning)
    return dict(key=c['key'],block=meta['block'],order=meta['order'],scores=scores,pairs=pairs)


def grade():
    from concurrent.futures import ProcessPoolExecutor
    spec,cases,arms=load_cases()
    names={c['key']+'-'+a+'.json.gz' for c in cases for a in arms}
    assert names=={p.name for p in (HERE/'traces').iterdir()}
    with ProcessPoolExecutor(max_workers=3) as pool:
        rows=list(pool.map(grade_case,[(spec,c,m,arms) for c,m in zip(cases,spec['cases'],strict=True)]))
    def summarize(paths):
        numbers={a:aggregate([r['scores'][a] for r in paths],'eval') for a in arms}
        effects={}
        for a in ('active','immediate','first'):
            probes=[r['pairs'][a] for r in paths]
            effects[a]=dict(immediate=sum(p['immediate'] for p in probes),later=sum(p['later'] for p in probes),
                changedActions=sum(len(p['changed']) for p in probes),positive=sum(p['later']>0 for p in probes),
                negative=sum(p['later']<0 for p in probes),learned=sum(p['learned'] for p in probes),
                extra=sum(p['additionalMeasurement'] for p in probes),
                changedByLearning=sum(p['learned']!=0 for p in probes),
                netVsMasked=round(numbers[a]['net']-numbers[dict(active='masked',immediate='omit',first='passive')[a]]['net'],8),
                netVsPassive=round(numbers[a]['net']-numbers['passive']['net'],8))
        return dict(arms=numbers,effects=effects)
    primary=summarize(rows)
    omit=[summarize([r for r in rows if r['block']!=i]) for i in range(5)]
    order=[summarize([r for r in rows if r['order']==i]) for i in range(2)]
    scores=primary['arms']
    def better(a,b):
        return all(scores[a][k]>scores[b][k] for k in ('hits','net'))
    test=all(better('active',a) for a in ('passive','masked'))
    test=test and primary['effects']['active']['later']>0 and primary['effects']['active']['learned']>0
    passes=test and all(better('active',a) for a in arms if a!='active') and all(
        min(s['effects']['active'][k] for k in ['netVsPassive','netVsMasked'])>0 for s in [*omit,*order])
    print(primary['effects'],flush=True)
    for a,r in scores.items():print(a,r['hits'],r['reads'],r['net'],r['priorBrier'],flush=True)
    return dict(protocol=PROTOCOL,inputs=INPUTS,primary=primary,passesPrimary=test,
                meetsPromotionCriteria=passes,promotion=False,omitBlock=omit,order=order,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    assert sys.argv[1:] in ([],['--record'])
    result=grade()
    file=HERE/'scores.json'
    if sys.argv[1:]:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert json.loads(file.read_bytes())==result
        binding=json.loads((HERE/'binding.json').read_bytes())
        for p in HERE.rglob('*'):
            if p.is_file() and p.name!='binding.json' and '__pycache__' not in p.parts:
                assert p.relative_to(REPO).as_posix() in binding
        for name,digest in binding.items():assert sha((REPO/name).read_bytes())==digest,name
