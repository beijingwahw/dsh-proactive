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
INPUTS = '96405e588b0c3fd05dd52b19d01362ebdfa2397ec8539e9e125cf0e12a0e1971'
from bellman import solve
from forecast import forecast
from functools import lru_cache


def revision(i, values):
    return {s:b64encode(json.dumps(dict(schema='config.v1', revision=i, value=values[j] if i else 1,
        unit='ms'), separators=(',',':')).encode()).decode() for j,s in enumerate(SCOPES)}


@lru_cache(1024)
def optimal(masses,n,h):
    return solve(masses, ((1,)*n,)*2, h)


def stopping(p,q,left,n,rule):
    # All registered windows contain a new revision for both candidates.
    # The forecast itself integrates unchanged revisions as well.
    ctx = p['context']
    key = ['none','inspect:s0','inspect:s1']
    h = min(5,left)
    m = ctx['conditionalEvidence']['arms']
    v = optimal(tuple(tuple(m[s]) for s in SCOPES),n,h)
    wait = v['wait'] if rule=='one-read-stopping.v1' else 0.
    gain = [0.,v['raw'][1]-wait,v['raw'][2]-wait]
    best = 2 if gain[2]>gain[1]+1e-12 else 1
    chosen = key[best] if gain[best]>1e-12 else 'none'
    plan = dict(version=rule,remainingTasks=left,horizon=h,noReadGoals=v['goals'][0],
        expectedGoals=dict(zip(key,v['goals'])),buyGain=dict(zip(key,v['raw'])),
        waitOption=v['wait'],waitSpendProbability=v['spend'],threshold=wait,
        currentActionLocked=False,consumer='full-label-learning',returnBoundClaimed=False,
        windowChanges={s:[True]*n for s in SCOPES})
    check(q['context']['stopping'],plan)
    check(q['context']['predictedGain'],dict(zip(key,gain)))
    assert q['context']['priorPredictions']==p['predictions'] and q['context']['quotedCost']==.4
    check(q['predictions'],dict(zip(key,v['immediate'])))
    assert q['candidates']==key and q['chosenModel']==chosen
    assert q['behaviorProbabilities']=={k:int(k==chosen) for k in key}
    return chosen,max(gain)


@lru_cache(1024)
def continuation(masses, n, current_law, h):
    # Every task in this registered evaluation has two changed source
    # revisions. Simulated successors include changed AND unchanged branches.
    return forecast(masses,((1,)*n,)*2,current_law,h)


def four_step(p, q, left, policy, n):
    ctx = p['context']
    arms = ctx['conditionalEvidence']['arms']
    h = min(4,left-1)
    law = tuple(p['behaviorProbabilities'][s] for s in SCOPES)
    effects = continuation(tuple(tuple(arms[s]) for s in SCOPES),n,law,h)
    keys = ['none','inspect:s0','inspect:s1']
    lifts = dict(zip(keys,[[0.]*h,*effects]))
    extra = {k:(0. if i==0 or not h else law[2-i]*(1+n)/(2+n)) for i,k in enumerate(keys)}
    plan = dict(version='four-successor-evidence.v1',remainingTasks=left,horizon=h,stepGoalLift=lifts,
        extraLabelProbability=extra,currentActionLocked=True,consumer='full-label-learning',
        continuation='no-further-inspections',windowChanges={s:[True]*n for s in SCOPES},returnBoundClaimed=False)
    check(q['context']['futureLabel'],plan)
    values = {k:(10.5*sum(v)-.4 if k!='none' else 0.) for k,v in lifts.items()}
    best = keys[2] if values[keys[2]]>values[keys[1]]+1e-12 else keys[1]
    selected = best if h and values[best]>1e-12 else 'none'
    current = sum(law[i]*p['predictions'][s] for i,s in enumerate(SCOPES))
    assert q['context']['priorPredictions'] == p['predictions'] and q['context']['quotedCost']==.4
    check(q['context']['predictedGain'],values)
    check(q['predictions'],dict.fromkeys(keys,current))
    assert q['candidates']==keys and q['chosenModel']==selected
    assert q['behaviorProbabilities']=={k:int(k==selected) for k in keys}
    return selected,max(values.values())


def score(spec, case, arm, trace):
    assert trace['protocol'] == PROTOCOL and trace['inputs'] == INPUTS
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith(('v24.','v22.'))
    state = trace['state']
    mode = arm if arm in ('static','frozen','reset','shuffled') else 'full'
    info = 'none' if mode!='full' or arm=='no-query' else 'value'
    reserve = arm == 'reserve'
    probe = arm=='four-step'
    rule = {'stopping':'one-read-stopping.v1','masked':'one-read-stopping.v1',
            'consume':'one-read-consume.v1'}.get(arm)
    masked = arm.endswith('masked')
    memory = dict(version='switching-task-evidence.v1', halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=1,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    if reserve:
        config['acquisitionRule'] = 'forecast-reserve.v1'
    if probe:
        config['acquisitionRule'] = 'four-successor-evidence.v1'
    if rule:
        config['acquisitionRule'] = rule
    if mode == 'shuffled':
        config['feedbackAblation'] = 'observed-scope-permutation.v1'
    if masked:
        config['informationLearning'] = 'action-only-feedback.v1'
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
            masses = {s: [1/6]*6 for s in SCOPES}
        if not frozen:
            masses = {s: advance(m) for s, m in masses.items()}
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
            assert ('forecast-reserve.v1' in d['policyVersion']) == reserve
            for k in ('one-read-stopping.v1','one-read-consume.v1'):
                assert (k in d['policyVersion']) == (rule==k)
            assert ('four-successor-evidence.v1' in d['policyVersion']) == probe
            assert ('action-only-feedback.v1' in d['policyVersion']) == masked
        ctx = p['context']
        if probe and not train:
            assert a['context']['actionLawSource'] == p['id']
        else:
            assert 'actionLawSource' not in a['context']
        if (probe or rule) and not train:
            assert ctx['acquisitionRule']==config['acquisitionRule']
            assert ctx['nextTaskAt'] == (start+3000 if i<23 else None)
            assert ctx['remainingTasks'] == 24-i
        if reserve and not train:
            assert ctx['remainingTasks'] == 24-i
        assert ctx['baselineDigests'] == digests(base) and ctx['conditionalMemory'] == memory
        assert q['context']['parentDecisionId'] == a['context']['priorDecisionId'] == p['id']
        assert a['context']['informationDecisionId'] == q['id']
        check(ctx['conditionalEvidence'], dict(**memory, arms=masses, tick=tick, taskAt=clock, observed=observed))
        n = 0 if reset else 8 if frozen else i
        raw = {s:(1+n)/(2+n) for s in SCOPES}
        assert ctx['windowForecast']['samples'] == {s:n for s in SCOPES}
        assert ctx['rawPredictions'] == raw
        cond = {s: predict(advance(m) if frozen else m) for s,m in masses.items()}
        check(ctx['conditionalPredictions'], cond)
        check(p['predictions'], {s:raw[s]*cond[s] for s in SCOPES})
        # Original binary64 values decide ties. Check forecasts above with
        # independent matrix algebra before using this captured rounding.
        nets = {s:10*x-.2-.1-1-.4-.5*(1-x) for s,x in p['predictions'].items()}
        check(ctx['expectedNetValue'], nets)
        best = max(SCOPES, key=nets.get)
        action(p, case['draws'][i][0], best, 'prior')
        assert ('stopping' in q['context'])==bool(rule and not train and reads)
        assert ('futureLabel' in q['context'])==bool(probe and not train and reads)
        if probe and not train and reads:
            selected, gain = four_step(p, q, 24-i, policy, n)
        elif rule and not train and reads:
            selected, gain = stopping(p,q,24-i,n,rule)
        else:
            selected, gain = acquisition(p, policy, reads, reserve, history, q, 24-i)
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
            if not masked:
                labels[scope] = 'verified-observation'
            if not probe:
                best = max(SCOPES, key=final.get)
        else:
            assert observation is None and a['context']['observedRevision'] is None
        assert a['predictions'] == final
        chosen = action(a, case['draws'][i][1], best, 'action')
        ok = truth[chosen]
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
                masses[target] = update(masses[target], y)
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
    check(state['learner']['conditionalMemory'], dict(**memory, tick=tick, taskAt=clock, arms=masses, observed=observed))
    for k, cap in spec['budget'].items():
        assert totals['train'][k] + totals['eval'][k] <= cap, (k, cap)
    return dict(**totals, misses=misses, queries=queries, choices=choices)

def match(runs, rows, treatment, mask):
    active, blind, plain = [runs[a]['state']['records'] for a in (treatment, mask, 'no-query')]
    when = None
    extra = False
    changes = []
    for i, (a,b,c) in enumerate(zip(active,blind,plain)):
        assert a['observation']['files'] == b['observation']['files'] == c['observation']['files']
        # Before the read, all three arms must be indistinguishable.
        # On the purchase window the inspected action MAY depart from
        # no-query, but must match masked through settlement.
        if when is None:
            for key in ('predictions','behaviorProbabilities','chosenModel'):
                assert b['priorDecision'][key]==c['priorDecision'][key]
            if not b['information']['attempts']:
                for key in ('predictions','behaviorProbabilities','chosenModel'):
                    assert b['decision'][key]==c['decision'][key]
        if not extra:
            for key in ('predictions','behaviorProbabilities','chosenModel'):
                for stage in ('priorDecision','decision'):
                    assert a[stage][key] == b[stage][key]
            assert a['verdict']['goalAchieved'] == b['verdict']['goalAchieved']
        aq, bq = a['information'], b['information']
        assert aq['attempts'] == bq['attempts']
        assert aq['decision']['chosenModel'] == bq['decision']['chosenModel']
        if aq['attempts']:
            assert when is None
            when = i-8
            for k in ('at','scope','digest','bytes','qualifies'):
                assert aq['observation'][k] == bq['observation'][k]
            assert aq['operationId'] == bq['operationId']
            assert aq['decision']['context']['stopping'] == bq['decision']['context']['stopping']
            extra = aq['observation']['scope'] != a['decision']['chosenModel']
        if a['decision']['chosenModel'] != b['decision']['chosenModel']:
            assert extra and i-8 > when
            changes.append([i-8,int(a['verdict']['goalAchieved'])-int(b['verdict']['goalAchieved'])])
    lift = sum(d for i,d in changes)
    arm = rows[treatment]['eval']
    assert lift == arm['hits']-rows[mask]['eval']['hits']
    baseline = rows['no-query']['eval']
    assert abs(arm['logicalNet']-rows[mask]['eval']['logicalNet']-10.5*lift)<1e-9
    assert abs(arm['logicalNet']-baseline['logicalNet']-(10.5*(arm['hits']-baseline['hits'])-.4*int(when is not None)))<1e-9
    return dict(readAt=when, extraLabel=extra, changed=changes, laterHits=lift,
        versusMask=round(arm['net']-rows[mask]['eval']['net'],8),
        versusNoQuery=round(arm['net']-rows['no-query']['eval']['net'],8))


def load_cases():
    spec = protocol()
    arms = [spec['candidate'],*spec['controls']]
    inputs = (HERE/'inputs.json').read_bytes()
    assert sha(inputs) == INPUTS
    natural = observations(spec['source'])
    assert len(natural)==72 and natural[-1]['day']<'2026-09-07'
    for batch in (107,108):
        old = HERE.parent/f'phase3-batch{batch}/upptime/snapshots.json'
        assert set(json.loads((HERE/'upptime/snapshots.json').read_bytes())).isdisjoint(json.loads(old.read_bytes()))
    cases = [{**c,'values':series(c,natural)} for c in spec['cases']]
    assert json.loads(inputs) == dict(protocol=PROTOCOL, arms=arms, train=8, evaluate=16, budget=spec['budget'],
        cases=[{k:c[k] for k in ('key','draws','values')} for c in cases])
    return spec, cases, arms


def compare_timing(runs,rows):
    active,consume = [runs[k]['state']['records'][8:] for k in ('stopping','consume')]
    read = lambda path: next((i for i,r in enumerate(path) if r['information']['attempts']),None)
    x,y = read(active),read(consume)
    assert y is not None or x is None
    assert x is None or x>=y
    start = y if y is not None else len(active)
    for i,(a,b) in enumerate(zip(active,consume)):
        for k in ('chosenModel','behaviorProbabilities','predictions'):
            if i<=start or x==y:
                assert a['priorDecision'][k]==b['priorDecision'][k]
            if i<start or x==y:
                assert a['decision'][k]==b['decision'][k]
        if i<=start:
            first,second = (r['information']['decision']['context']['stopping'] for r in (a,b))
            for key in ('expectedGoals','buyGain','waitOption','waitSpendProbability'):
                assert first[key]==second[key]
    diff = [int(a['verdict']['goalAchieved'])-int(b['verdict']['goalAchieved']) for a,b in zip(active,consume)]
    if x==y:
        assert all(d==0 for d in diff)
    early = diff[start] if y is not None else 0
    later = sum(diff)-early
    n1,n2 = (rows[k]['eval'] for k in ('stopping','consume'))
    logical = 10.5*sum(diff)-.4*(int(x is not None)-int(y is not None))
    check(n1['logicalNet']-n2['logicalNet'],logical)
    return dict(deferred=x!=y,stopping=x,consume=y,immediate=early,later=later,deltas=diff,
                logicalNet=logical,net=round(n1['net']-n2['net'],8))


def grade(folder):
    spec, cases, arms = load_cases()
    paths = []
    for case in cases:
        # Recording may overlap collection. Read only complete gzip streams.
        if sys.argv[1:] == ['--record']:
            import time
            for _ in range(300):
                if all((folder/(case['key']+'-'+a+'.json.gz')).is_file() for a in arms):
                    break
                time.sleep(1)
        rows, runs = {}, {}
        for a in arms:
            try:
                with gzip.open(folder/(case['key']+'-'+a+'.json.gz')) as f:
                    runs[a] = json.load(f)
                rows[a] = score(spec,case,a,runs[a])
            except Exception:
                print('error scoring',case['key'],a,file=sys.stderr)
                raise
        assert all(row['train']['reads']==0 and row['train']['hits']==rows['no-query']['train']['hits']
                   for row in rows.values())
        comparisons = match(runs,rows,'stopping','masked')
        timing = compare_timing(runs,rows)
        gains = [max(q['context']['predictedGain'][k] for k in q['candidates'][1:])
                 for r in runs['stopping']['state']['records'][8:]
                 if 'stopping' in (q:=r['information']['decision'])['context']]
        paths.append(dict(key=case['key'],cohort=case['cohort'],arms=rows,matched=comparisons,timing=timing,
                          bestPredictedMargin=max(gains)))
        if sys.argv[1:] == ['--record']:
            print(len(paths),case['cohort'],timing['logicalNet'],flush=True)
    assert len(list(folder.glob('*'))) == len(paths)*len(arms)
    groups = {}
    for group in sorted({r['cohort'] for r in paths}):
        subset = [p for p in paths if p['cohort']==group]
        group_rows = {}
        for arm in arms:
            group_rows[arm] = aggregate([p['arms'][arm] for p in subset],'eval')
        pairs = [p['matched'] for p in subset]
        contrasts = dict(reads=sum(p['readAt'] is not None for p in pairs),
            extra=sum(p['extraLabel'] for p in pairs), actionDifferences=sum(len(p['changed']) for p in pairs),
            hits=sum(p['laterHits'] for p in pairs),
            versusMask=round(sum(p['versusMask'] for p in pairs),6),
            versusNoQuery=round(sum(p['versusNoQuery'] for p in pairs),6))
        timing = [p['timing'] for p in subset]
        contrasts.update(deferred=sum(t['deferred'] for t in timing),
            immediate=sum(t['immediate'] for t in timing), later=sum(t['later'] for t in timing),
            versusConsume=round(sum(t['net'] for t in timing),6),
            logicalVersusConsume=round(sum(t['logicalNet'] for t in timing),6))
        groups[group] = dict(arms=group_rows,contrasts=contrasts,
                            bestPredictedMargin=max(p['bestPredictedMargin'] for p in subset))
        print(group, 'max margin',round(groups[group]['bestPredictedMargin'],4), contrasts)
    return dict(protocol=PROTOCOL, inputs=INPUTS, promotion=False, cohorts=groups, paths=paths,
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
