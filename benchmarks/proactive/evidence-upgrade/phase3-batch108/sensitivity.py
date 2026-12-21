"""Post-hoc conditional expectation over future 48-bit draws.

Fix files, purchase, selected action at purchase and preceding history.
Enumerate both subsequent actions with their own updated observations.
The joint expectation of a difference is the difference of the marginals,
also when both policies use the same uniform cells.
"""
from functools import lru_cache
import gzip
import json
import sys
from forecast import advance, law, probability, GRID
from verify import HERE, load_cases, SCOPES


def integrate(case, records, start):
    # All admitted windows in the registered holdout change both revisions.
    # Future windows therefore have deterministic exposure counts.
    first = records[start]['priorDecision']['context']['conditionalEvidence']['arms']
    roots = [tuple(first[s]) for s in SCOPES]
    denominators = [GRID**k for k in range(1,len(records)-start+1)]
    numerators = [0]*len(denominators)
    leaves = 0
    future = case['values']
    for i in range(start,len(records)):
        assert not records[i]['information']['attempts']
        assert all(records[i]['verdict']['changed'][s] for s in SCOPES)
        assert records[i]['verdict']['accepted'] == {
            s:0<=v<=1000 for s,v in zip(SCOPES,future[i])}

    @lru_cache(maxsize=8192)
    def move(mass, label):
        return advance(mass,label)

    def branch(i, x, y, count, observed):
        nonlocal leaves
        rate = (i+1)/(i+2)
        goals = (rate*probability(x),rate*probability(y))
        cut = int(law(*goals)[0]*GRID)
        draw = case['draws'][i][1]
        if observed:
            d = records[i]['decision']
            assert d['predictions']==dict(zip(SCOPES,goals))
            assert d['context']['actionDistribution']['thresholds']['s0']==cut
            assert d['chosenModel']==SCOPES[int(draw>=cut)]
        for index, cells in enumerate((cut,GRID-cut)):
            hit = int(0<=future[i][index]<=1000)
            assignments = count*cells
            numerators[i-start] += assignments*hit
            if i+1==len(records):
                leaves += 1
            else:
                branch(i+1,move(x,hit if index==0 else None),move(y,hit if index==1 else None),
                       assignments,observed and index==int(draw>=cut))

    branch(start,*roots,1,True)
    assert leaves == 2**len(denominators)
    assert all(0<=n<=d for n,d in zip(numerators,denominators))
    move.cache_clear()
    return numerators,leaves


def evaluate():
    _,cases,_ = load_cases()
    result = []
    for case in cases:
        paths = []
        for arm in ('four-step','masked'):
            with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
                paths.append(json.load(f)['state']['records'])
        active, blind = paths
        purchases = [i for i,r in enumerate(active) if r['information']['attempts']]
        if not purchases:
            continue
        i, = purchases
        assert i>=8 and i+1<len(active)
        assert active[i]['decision']['chosenModel'] == blind[i]['decision']['chosenModel']
        assert active[i]['information']['observation']['bytes']==blind[i]['information']['observation']['bytes']
        treated, leaves = integrate(case,active,i+1)
        control, n = integrate(case,blind,i+1)
        assert leaves == n
        delta = [(x-y)/GRID**k for k,(x,y) in enumerate(zip(treated,control),1)]
        total = sum((x-y)*GRID**(len(delta)-k) for k,(x,y) in enumerate(zip(treated,control),1))
        exact = total/GRID**len(delta)
        assert abs(exact-sum(delta))<1e-12
        result.append(dict(key=case['key'], cohort=case['cohort'], readAt=i-8, leavesPerPolicy=leaves,
            conditionalDeltaByLag=delta, expectedHitsDelta=exact, throughFour=sum(delta[:4]),
            later=sum(delta[4:]), logicalVersusNoQuery=10.5*exact-.4,
            numerator=str(total), denominatorPowerOfTwo=48*len(delta)))
    groups = {}
    for cohort in sorted({c['cohort'] for c in cases}):
        rows = [r for r in result if r['cohort']==cohort]
        groups[cohort] = dict(purchases=len(rows), expectedHitsDelta=sum(r['expectedHitsDelta'] for r in rows),
            throughFour=sum(r['throughFour'] for r in rows),later=sum(r['later'] for r in rows),
            logicalVersusNoQuery=sum(r['logicalVersusNoQuery'] for r in rows))
    return dict(classification='post-hoc simulation fixed realized purchase histories and file trajectories, no timing claim',
                cohorts=groups, purchases=result)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    report = evaluate()
    out = HERE/'sensitivity.json'
    if sys.argv[1:] == ['--record']:
        with out.open('x') as f:
            json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==report
    print(report['cohorts'])
