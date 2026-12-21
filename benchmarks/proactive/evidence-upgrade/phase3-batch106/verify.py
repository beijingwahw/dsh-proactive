"""Reconstruct outcomes, acquisition and action laws from original file receipts, without Node."""
from base64 import b64encode, b64decode
from collections import Counter
from functools import lru_cache
import gzip
import hashlib
import json
from math import isfinite
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
PROTOCOL = '63767b4feabb8f9570fbe6943f23383fc986617cc9a861cee48ec9572431440d'
STRESS = '56bb3678fb534a88f52ca6ef10c176c25cb00f02acef0bbc3a9dd2059d46d73c'
SCOPES = ['s0', 's1']
GRID = 2**48
KEEP = 2**(-1/8)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def check(actual, expected):
    if isinstance(expected, float):
        assert isfinite(actual) and abs(actual - expected) < 2e-12, (actual, expected)
    elif isinstance(expected, dict):
        assert actual.keys() == expected.keys(), (actual.keys(), expected.keys())
        for key, value in expected.items():
            check(actual[key], value)
    elif isinstance(expected, list):
        assert len(actual) == len(expected)
        for x, y in zip(actual, expected):
            check(x, y)
    else:
        assert actual == expected, (actual, expected)


def advance(mass):
    # Explicit six by six matrix, independent of the runtime's factored update.
    if isinstance(mass, dict):
        return {k: v * KEEP for k, v in mass.items()}
    out = []
    for j in range(6):
        same = (63/64, 1/64, .5)[j//2]
        out.append(sum(p * ((1-KEEP)/3 + KEEP * (i//2 == j//2)) *
                       (same if i%2 == j%2 else 1-same) for i, p in enumerate(mass)))
    return out


def predict(mass):
    if isinstance(mass, dict):
        return (1+mass['successes'])/(2+sum(mass.values()))
    return sum(mass[1::2])


def update(mass, valid):
    if isinstance(mass, dict):
        mass['successes' if valid else 'failures'] += 1
        return mass
    scale = sum(mass[int(valid)::2])
    return [p/scale if i%2 == valid else 0. for i, p in enumerate(mass)]


def opportunity(history, left, reads):
    @lru_cache(None)
    def value(t, b):
        if t == 0 or b == 0 or not history:
            return 0.
        return sum(max(value(t-1, b), v+value(t-1, b-1)) for v in history)/len(history)
    return max(0., value(left-1, reads)-value(left-1, reads-1))


def law(best):
    n = (19 if best == 's0' else 1)*GRID//20
    return {'s0': n/GRID, 's1': 1-n/GRID}


def action(d, draw, best, stage):
    probabilities = law(best)
    assert d['candidates'] == SCOPES and d['behaviorProbabilities'] == probabilities
    cut = int(probabilities['s0']*GRID)
    assert d['context']['actionRandomization'] == {
        'method': 'host-uniform-48.v1', 'sourceId': 'common-draws', 'stage': stage, 'numerator': draw}
    assert d['context']['actionDistribution'] == {'version': 'epsilon-uniform-48.v1', 'grid': GRID,
        'preferred': best, 'thresholds': {'s0': cut, 's1': GRID}}
    chosen = 's0' if draw < cut else 's1'
    assert d['chosenModel'] == chosen
    return chosen


def acquisition(prior, policy, reads, reserve, history, q, left):
    def expected(probs, weights=None):
        if weights is None:
            weights = law(max(SCOPES, key=probs.get))
        return sum(probs[s]*weights[s] for s in SCOPES)

    forecasts = {'none': expected(prior['predictions'], prior['behaviorProbabilities'])}
    gains = {'none': 0.}
    if reads:
        for scope, p in prior['predictions'].items():
            one = expected({**prior['predictions'], scope: 1})
            zero = expected({**prior['predictions'], scope: 0})
            name = 'inspect:' + scope
            forecasts[name] = p*one + (1-p)*zero
            gains[name] = (forecasts[name] - forecasts['none'])*10.5 - .4
    assert q['candidates'] == list(forecasts)
    check(q['predictions'], forecasts)
    context = q['context']
    check(context['predictedGain'], gains)
    assert context['quotedCost'] == .4 and context['priorPredictions'] == prior['predictions']
    selected = 'none'
    if reads and policy != 'none':
        best = max(list(gains)[1:], key=gains.get)
        if reserve:
            ids = [i for i, _ in history[::-1][:32]]
            values = [v for _, v in history[::-1][:32]]
            price = opportunity(values, left, reads)
            if gains[best] > price + 1e-12:
                selected = best
            check(context['inspectionReserve'], dict(version='forecast-reserve.v1', sources=ids,
                opportunities=values, remainingTasks=left, remainingReads=reads,
                reservationValue=price, selected=selected))
        elif policy == 'always' or gains[best] > 0:
            selected = best
    if not (reads and reserve and policy != 'none'):
        assert 'inspectionReserve' not in context
    assert q['chosenModel'] == selected, (selected, q['chosenModel'], gains)
    assert q['behaviorProbabilities'] == {k: int(k == selected) for k in forecasts}
    return selected, max(gains.values())


def revision(i, bit):
    return {scope: b64encode(json.dumps(dict(schema='config.v1', revision=i,
        value=1 if not i else 73 if (bit[index] if isinstance(bit, list) else index == bit) else -1, unit='ms'),
        separators=(',', ':')).encode()).decode() for index, scope in enumerate(SCOPES)}


def digests(files):
    return {s: sha(b64decode(raw, validate=True)) for s, raw in files.items()}


def check_ledger(state, trace):
    ops = {o['id']: o for o in state['operations']['records']}
    assert len(ops) == len(state['operations']['records'])
    assert {op + '.json' for op in ops} == trace['artifacts'].keys()
    attempts, used = set(), set()

    def verify(operation, task, receipt, at, status, query=False):
        assert operation not in used
        used.add(operation)
        o = ops[operation]
        assert o['state'] == status and not o['cancelRequested']
        assert o['identity'] == dict(tenantId='task-series', instanceId=task,
           occurrence='inspect-config-v1' if query else 'verify-valid-config-v1')
        attempt, = o['attempts']
        assert attempt['startedAt'] == at and attempt['state'] == 'tool-completed'
        assert attempt['id'] not in attempts
        attempts.add(attempt['id'])
        if status != 'tool-completed':
            assert o['reconciled']['receiptId'] == receipt and o['reconciled']['state'] == status
        else:
            assert 'reconciled' not in o
        return trace['artifacts'][operation+'.json']
    return verify, used

def check_learning(plastic, events):
    genesis = '0'*64
    previous = genesis
    receipts, history, counts = [], [], Counter()
    for event in events:
        d, kind, at = event['decisionId'], event['evidenceKind'], event['at']
        arm = event['contributors'][0]['agentId']
        p, y = event['forecastP'], int(event['success'])
        counts[arm] += 1
        history.append(dict(p=p, y=y))
        suffix = json.dumps([d, kind], separators=(',', ':'))
        def digest(prev, t):
            return sha(f'{prev}|decision:{d}|{arm}:0::{y}:|{y}|{p}|{t}|file-goal-given-change|decision:{suffix}'.encode())
        receipts.append(['decision:'+d, digest(genesis, 0)])
        previous = event['hash'] = digest(previous, at)
    assert plastic['events'] == events[-10:]
    assert plastic['chainHead'] == previous
    assert plastic['chainAnchor'] == (events[-11]['hash'] if len(events) > 10 else genesis)
    assert plastic['received'] == receipts
    calibrator = plastic['learner']['calibrator']
    assert not calibrator['active'] and calibrator['iso']['history'] == history
    assert calibrator['platt']['steps'] == len(history)
    profiles = dict(plastic['learner']['arms'])
    for arm, count in counts.items():
        assert profiles[arm]['tokensN'] == count and profiles[arm]['tokensMean'] == 0
        assert profiles[arm]['costN'] == profiles[arm]['costSum'] == 0


def score(spec, case, arm, trace):
    assert trace['protocol'] == (STRESS if 'bundle' in spec else PROTOCOL)
    assert trace['key'] == case['key'] and trace['arm'] == arm
    assert trace['node'].startswith('v22.' if 'bundle' in spec else 'v24.')
    state = trace['state']
    mode = 'static' if arm.startswith('static') else arm if arm in ('frozen','reset','shuffled') else 'full'
    info = 'none' if arm in ('no-query','static') else 'always' if arm == 'static-early' else 'value'
    reserve = arm in ('switch-reserve','discount-reserve','frozen','reset','shuffled')
    discount = arm.startswith('discount')
    memory = dict(version=('discounted' if discount else 'switching')+'-task-evidence.v1', halfLifeTasks=8)
    config = dict(tenantId='task-series', scopes=SCOPES, seed=5931, mode=mode, objective='valid-config',
        forecast='task-window', information=info, trainingInformation='none', informationBudget=4,
        conditionalMemory=memory, actionSampling='epsilon-uniform-48.v1',
        actionEntropy=dict(method='host-uniform-48.v1', sourceId='common-draws'))
    if reserve:
        config['acquisitionRule'] = 'forecast-reserve.v1'
    if mode == 'shuffled':
        config['feedbackAblation'] = 'observed-scope-permutation.v1'
    assert state['config'] == config
    assert len(state['records']) == len(trace['receipts']) == len(trace['meters']) == 24
    assert state['initial'] == revision(0, None)
    verify, used = check_ledger(state, trace)
    ids, reads, history, events = set(), 4, [], []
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
            masses = {s: dict(successes=0., failures=0.) if discount else [1/6]*6 for s in SCOPES}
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
                limit=4, spent=4-reads, remaining=reads)
            assert ('forecast-reserve.v1' in d['policyVersion']) == reserve
        ctx = p['context']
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
        selected, gain = acquisition(p, policy, reads, reserve, history, q, 24-i)
        if not frozen and reads:
            history.append((q['id'], gain))
        files = revision(i+1, case['valid'][i])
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
                shuffle = not train and mode == 'shuffled'
                target = SCOPES[1-SCOPES.index(scope)] if shuffle else scope
                y = truth[scope]
                masses[target] = update(masses[target], y)
                observed[target] = y
                did = p['id']+'/conditional-goal/'+target
                events.append(dict(taskId='decision:'+did, decisionId=did, success=y,
                    forecastP=ctx['conditionalPredictions'][target], at=end,
                    taskContext='file-goal-given-change', source='direct',
                    evidenceKind='synthetic-feedback' if shuffle else kind,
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

def aggregate(rows, phase):
    totals = Counter()
    for row in rows:
        totals.update(row[phase])
    for name in ('brier','priorBrier'):
        totals[name] /= totals['actions']
    return {key:round(value, 8) for key,value in totals.items()}


def verify(stress=False, record=False):
    protocol = (HERE/('stress.json' if stress else 'protocol.json')).read_bytes()
    folder = HERE/('stress-traces' if stress else 'traces')
    assert sha(protocol) == (STRESS if stress else PROTOCOL)
    spec = json.loads(protocol)
    if stress:
        assert spec['bundle'] == sha((REPO/'dist/index.mjs').read_bytes())
        assert spec['generatedAfter'] == sha((HERE/'scores.json').read_bytes())
    cases = spec['cases']
    candidate = spec['candidate']
    arms = [candidate, *spec['gates']]
    results = {arm: [] for arm in arms}
    paths = []
    for case in cases:
        path = dict(key=case['key'], family=case['family'], arms={})
        for arm in arms:
            try:
                with gzip.open(folder/(case['key']+'-'+arm+'.json.gz')) as f:
                    result = score(spec, case, arm, json.load(f))
                results[arm].append(result)
                path['arms'][arm] = result
            except Exception:
                print('failed on', case['key'], arm, file=sys.stderr)
                raise
        paths.append(path)
    assert len(list(folder.glob('*'))) == len(paths)*len(arms)
    summary = {a: aggregate(rows, 'eval') for a, rows in results.items()}
    comparisons = {}
    for arm in spec['gates']:
        values = [a['eval']['net']-b['eval']['net'] for a,b in zip(results[candidate],results[arm])]
        comparisons[arm] = dict(delta=round(sum(values), 8), pathDeltas=[round(v, 8) for v in values],
            logicalDelta=round(summary[candidate]['logicalNet']-summary[arm]['logicalNet'], 8))
    groups = {family:{a:aggregate([p['arms'][a] for p in paths if p['family'] == family], 'eval')
                      for a in arms} for family in sorted({c['family'] for c in cases})}
    report = dict(protocol=sha(protocol), classification=spec['classification'], primary=spec['primary'],
        promotion=False, ope='unidentified across deterministic acquisition policies; zero support',
        train={a:aggregate(rows, 'train') for a,rows in results.items()},
        evaluation=summary, candidateMinusControl=comparisons, byFamily=groups, paths=paths)
    target = HERE/('stress-scores.json' if stress else 'scores.json')
    if record:
        with target.open('x', encoding='utf8') as out:
            json.dump(report, out, indent=2, allow_nan=False)
    else:
        assert json.loads(target.read_bytes()) == report
        binding = json.loads((HERE/'binding.json').read_bytes())
        expected = {str(p.relative_to(REPO).as_posix()) for p in HERE.rglob('*')
                    if p.is_file() and p.name != 'binding.json' and '__pycache__' not in p.parts}
        assert expected <= binding.keys()
        for name, digest in binding.items():
            assert sha((REPO/name).read_bytes()) == digest, name
    print('arm                eval net    hits  reads  prior Brier  post Brier')
    for arm,x in summary.items():
        print(f"{arm:17} {x['net']:9.4f} {x['hits']:6} {x['reads']:6} {x['priorBrier']:12.6f} {x['brier']:11.6f}")


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions are required')
    if sys.argv[1:] in (['--record'], ['--record-stress']):
        verify(stress=sys.argv[1] == '--record-stress', record=True)
    else:
        assert len(sys.argv) == 1
        verify()
        verify(stress=True)
