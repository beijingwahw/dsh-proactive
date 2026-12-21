"""Post-hoc one-read replays. Exogenous files and fixed draws only, no inference from overlap."""
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases, preferred, prior, check, sum3, condition


def step(mass):
    # Use the actual binary64 order to resolve near ties. Check the
    # numerics against the independent six-state matrix at every window.
    y, n = sum3(mass[1::2]), sum3(mass[0::2])
    result = []
    for j,p in enumerate((63/64,1/64,1/2)):
        b = mass[2*j]*prior.KEEP + n*(1-prior.KEEP)/3
        a = mass[2*j+1]*prior.KEEP + y*(1-prior.KEEP)/3
        result += [b*p+a*(1-p), a*p+b*(1-p)]
    check(result, prior.advance(mass))
    return result


def replay(case, when, target, actual=None):
    belief = [[1/6]*6,[1/6]*6]
    path = []
    for i,observations in enumerate(case['values']):
        belief = [step(m) for m in belief]
        values = [sum3(m[1::2])*((i+1)/(i+2)) for m in belief]
        p0 = prior.law(preferred(values))['s0']
        selected = int(case['draws'][i][1] >= p0*prior.GRID)
        if actual is not None:
            assert values == [actual[i]['priorDecision']['predictions'][s] for s in SCOPES]
            assert actual[i]['decision']['chosenModel'] == SCOPES[selected]
        ok = [0 <= v <= 1000 for v in observations]
        path.append((selected, int(ok[selected])))
        for j in range(2):
            if selected == j or (when == i and target == j):
                belief[j] = condition(belief[j],ok[j])
    return path


def evaluate(case):
    paths = {}
    for arm in ('no-query','one-step','four-step','masked'):
        with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
            records = json.load(f)['state']['records']
        paid = [(i,SCOPES.index(r['information']['observation']['scope']))
                for i,r in enumerate(records) if r['information']['attempts']]
        when, target = paid[0] if paid and not arm.endswith('masked') else (None,None)
        paths[arm] = replay(case,when,target,records)
    base = paths['no-query']
    assert paths['masked']==base
    with gzip.open(HERE/'traces'/(case['key']+'-four-step.json.gz')) as f:
        decisions=json.load(f)['state']['records']
    rows = []
    for i in range(8,23):
        for j in range(2):
            path = replay(case,i,j)
            assert path[:i+1] == base[:i+1]
            deltas = [x[1]-y[1] for x,y in zip(path[i+1:], base[i+1:])]
            q=decisions[i]['information']['decision']
            k='inspect:'+SCOPES[j]
            if q['chosenModel']==k:
                assert path==paths['four-step']
            rows.append(dict(window=i-8,scope=SCOPES[j],redundant=j==base[i][0],
                predictedMargin=q['context']['predictedGain'].get(k), bought=q['chosenModel']==k,
                withinHorizon=sum(deltas[:4]),afterHorizon=sum(deltas[4:]),
                actionChanges=sum(x[0]!=y[0] for x,y in zip(path,base)),
                nextGoalDelta=deltas[0], laterGoalDelta=sum(deltas), logicalDelta=10.5*sum(deltas)-.4))
    return dict(key=case['key'],cohort=case['cohort'],alternatives=rows)


def diagnose():
    _,cases,_ = load_cases()
    results = [evaluate(c) for c in cases]
    groups = {}
    for cohort in sorted({p['cohort'] for p in results}):
        group = [p for p in results if p['cohort']==cohort]
        nonduplicate = [q for p in group for q in p['alternatives'] if not q['redundant']]
        groups[cohort] = dict(paths=len(group),distinctLabels=len(nonduplicate),
            changed=sum(bool(q['actionChanges']) for q in nonduplicate),
            positive=sum(q['laterGoalDelta']>0 for q in nonduplicate),
            negative=sum(q['laterGoalDelta']<0 for q in nonduplicate),
            nextPositive=sum(q['nextGoalDelta']>0 for q in nonduplicate),
            withinPositive=sum(q['withinHorizon']>0 for q in nonduplicate),
            withinNegative=sum(q['withinHorizon']<0 for q in nonduplicate),
            laterOpportunityAfterSpend=sum(q['laterGoalDelta']>0 and q['predictedMargin'] is None for q in nonduplicate),
            boughtPositive=sum(q['bought'] and q['laterGoalDelta']>0 for q in nonduplicate),
            pathsWithOpportunity=sum(any(q['laterGoalDelta']>0 for q in p['alternatives']) for p in group))
    return dict(classification='post-hoc simulator, fixed files and draws, no CPU or wall, not an executable oracle policy',
                cohorts=groups, paths=results)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    result = diagnose()
    path = HERE/'frontier.json'
    if sys.argv[1:] == ['--record']:
        with path.open('x',encoding='utf8') as f:
            json.dump(result,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(result['cohorts'])
