"""Post-hoc randomization check, not an estimate of adaptive policy value.
Fix the observed one-read schedules, replacing action uniforms with their
whole 48-bit grids from the first opportunity. Neither schedule is re-fit.
"""
import gzip
import json
import sys
from functools import lru_cache
from verify import HERE, SCOPES, load_cases
from forecast import advance, law, probability, GRID, KEEP


def schedule(rows):
    events = [(i,SCOPES.index(r['information']['observation']['scope']))
              for i,r in enumerate(rows) if r['information']['attempts']]
    assert len(events)<=1
    return events[0] if events else (None,None)


def integrate(case, rows, start, learn):
    # Raw files are external to the policy. Every revision differs.
    facts = [tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    read, target = schedule(rows)
    prior = rows[start]['priorDecision']['context']['conditionalEvidence']['arms']
    roots = tuple(tuple(prior[s]) for s in SCOPES)
    for i in range(start,len(rows)):
        assert all(rows[i]['verdict']['changed'].values())
        assert tuple(rows[i]['verdict']['accepted'][s] for s in SCOPES)==facts[i]
    numerators = [0]*(len(rows)-start)
    # All hit counts after the last disagreement are independent of the
    # action. Integrate these terminal levels analytically.
    last = max((i for i in range(start,len(rows)) if facts[i][0]!=facts[i][1]),default=start-1)
    for i in range(last+1,len(rows)):
        numerators[i-start]=facts[i][0]*GRID**(i-start+1)

    @lru_cache(32768)
    def move(mass, outcome):
        # Factored transition, checked against the matrix on the factual path.
        m=mass
        if outcome is not None:
            den=m[outcome]+m[2+outcome]+m[4+outcome]
            m=tuple(x/den if i%2==outcome else 0. for i,x in enumerate(m))
        yes, no = probability(m),m[0]+m[2]+m[4]
        y,n = yes*(1-KEEP)/3,no*(1-KEEP)/3
        vals=[]
        for j,same in ((0,63/64),(2,1/64),(4,.5)):
            a,b=m[j]*KEEP+n,m[j+1]*KEEP+y
            vals.extend((a*same+b*(1-same),b*same+a*(1-same)))
        return tuple(vals)

    def branch(i, x, y, cells, factual):
        scale = (i+1)/(i+2)
        p = [scale*probability(x),scale*probability(y)]
        prior_cut = int(law(*p)[0]*GRID)
        cut = prior_cut
        if i==read:
            p[target] = facts[i][target]
            cut = (1 if p[1]>p[0] else 19)*GRID//20
        draw = case['draws'][i][1]
        if factual:
            d = rows[i]['decision']
            assert rows[i]['priorDecision']['context']['actionDistribution']['thresholds']['s0']==prior_cut
            assert d['predictions']==dict(zip(SCOPES,p))
            assert d['context']['actionDistribution']['thresholds']['s0']==cut
            assert d['chosenModel']==SCOPES[int(draw>=cut)]
        for chosen,n in enumerate((cut,GRID-cut)):
            count = cells*n
            numerators[i-start] += count*facts[i][chosen]
            if i==last:
                continue
            observed = target if i==read and learn else None
            u=facts[i][0] if chosen==0 or observed==0 else None
            v=facts[i][1] if chosen==1 or observed==1 else None
            if factual:
                assert move(x,u)==advance(x,u) and move(y,v)==advance(y,v)
            branch(i+1,move(x,u),move(y,v),count,factual and chosen==int(draw>=cut))

    if last>=start:
        branch(start,*roots,1,True)
    move.cache_clear()
    assert all(0<=v<=GRID**k for k,v in enumerate(numerators,1))
    return numerators,2**(last-start+1)


def evaluate():
    _, cases, _ = load_cases()
    rows = []
    for c in cases:
        arms = ['stopping','masked','consume']
        records = {}
        for a in arms:
            with gzip.open(HERE/'traces'/(c['key']+'-'+a+'.json.gz')) as stream:
                records[a]=json.load(stream)['state']['records']
        x, y = schedule(records['stopping']),schedule(records['consume'])
        assert schedule(records['masked'])==x
        start = y[0]
        if start is None:
            assert x==y
            continue
        assert x[0] is None or x[0]>=start
        before = [r[start]['priorDecision']['context']['conditionalEvidence'] for r in records.values()]
        assert before[0]==before[1]==before[2]
        arms_total = {}
        for a in arms:
            arms_total[a],explicit=integrate(c,records[a],start,a!='masked')
        if x==y:
            assert arms_total['consume']==arms_total['stopping']
        power = len(arms_total['stopping'])
        def diff(arm):
            delta = [u-v for u,v in zip(arms_total['stopping'],arms_total[arm])]
            exact = sum(v*GRID**(power-k) for k,v in enumerate(delta,1))
            per_step = [v/GRID**k for k,v in enumerate(delta,1)]
            assert abs(exact/GRID**power - sum(per_step)) < 1e-12
            return dict(numerator=str(exact),expectedHits=exact/GRID**power,byLag=per_step)
        feedback = diff('masked')
        assert not any(feedback['byLag'][:x[0]-start+1 if x[0] is not None else power])
        rows.append(dict(key=c['key'],cohort=c['cohort'],first=start,stopping=list(x),consume=list(y),
            pathsPerArm=2**power,prefixesPerArm=explicit,denominatorExponent=48*power,feedback=feedback,timing=diff('consume')))
    cohorts = {}
    for name in sorted({c['cohort'] for c in cases}):
        ps = [r for r in rows if r['cohort']==name]
        cohorts[name]=dict(pathsWithOffer=len(ps),leaves=sum(3*r['pathsPerArm'] for r in ps),
            integratedPrefixes=sum(3*r['prefixesPerArm'] for r in ps),
            timingHits=sum(r['timing']['expectedHits'] for r in ps),
            feedbackHits=sum(r['feedback']['expectedHits'] for r in ps),
            earliestWindow=sum(r['timing']['byLag'][0] for r in ps),
            later=sum(sum(r['timing']['byLag'][1:]) for r in ps))
    return dict(classification='conditional on fixed exogenous files and both realized schedules; no adaptive policy or compute claim',
                cohorts=cohorts,paths=rows)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    report=evaluate()
    path=HERE/'sensitivity.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and report==json.loads(path.read_bytes())
    print(report['cohorts'])
