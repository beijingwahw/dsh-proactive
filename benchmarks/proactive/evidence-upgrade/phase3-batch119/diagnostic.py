"""Secondary only. Integrate the final <=4 common draws with fixed external
revisions. Calibrate the original read price against its immediate target.
Never condition the choice of a preference on a hidden label.
"""
from itertools import product
from collections import Counter
from functools import lru_cache
import json
import gzip
import sys
from game import update, counts, pref, allowed, branch, region
from verify import HERE, load_cases, SCOPES, GRID, initial, project, check, forecast

CUTS=(0,GRID//20,19*GRID//20,GRID)
CELLS=list(zip(CUTS,CUTS[1:]))

def decompose(case,swap):
    name='mirror' if swap else 'traces'
    def rows(arm):
        with gzip.open(HERE/name/(case['key']+'-'+arm+'.json.gz')) as f:
            return json.load(f)['state']['records']
    ref=rows('reference')
    choices=[i for i,r in enumerate(ref) if r['information']['attempts']]
    passive=rows('passive')
    bits=[tuple(int(0<=x<=1000) for x in (values[::-1] if swap else values)) for values in case['values']]
    # Diagnostic ceiling only. The clairvoyant can look at both upcoming
    # labels, not the original action draw. It uses the same target restriction.
    m=(project(initial),)*2
    eligible=[]
    for i,r in enumerate(passive):
        preferred=pref(m,counts(i))
        assert SCOPES[preferred]==r['priorDecision']['context']['actionDistribution']['preferred']
        j=region(case['draws'][i][1])
        if j is None:j=preferred
        assert SCOPES[j]==r['decision']['chosenModel']
        if i>=8 and not bits[i][preferred] and bits[i][1-preferred]:eligible.append(i)
        m=update(m,j,bits[i][j])
    m=(project(initial),)*2
    out=dict(key=case['key'],swapped=swap,block=case['block'],cohort=case['cohort'],
             hindsightWindows=eligible,reads=len(choices),quoted=0,realizable=0,observed=0,possible=0,cells=0)
    if not choices:return out
    origin,=choices
    for i in range(origin+1):
        prior=ref[i]['priorDecision']
        rank=pref(m,counts(i))
        check([forecast(a) for a in m],[prior['context']['conditionalPredictions'][s] for s in SCOPES])
        assert SCOPES[rank]==prior['context']['actionDistribution']['preferred']
        if i<origin:
            j=SCOPES.index(ref[i]['decision']['chosenModel'])
            m=update(m,j,bits[i][j])
    plan=ref[origin]['information']['decision']['context']['referencePlan']
    k=SCOPES.index(plan['preferred'])
    assert k==rank
    # For a fixed physical pair the redirect succeeds on exactly the
    # middle interval if the preferred file fails and the other passes.
    p=[forecast(a)*((origin+1)/(origin+2)) for a in m]
    grid=(CUTS[2]-CUTS[1])/GRID
    quoted=(1-p[k])*p[1-k]*grid
    check(plan['buyGain'],quoted*10.5-.4)
    # Point marginals alone do not identify a profitable contrast. Sharp
    # conditional bounds over joint Bernoulli laws at the frozen marginals.
    low=grid*max(0.,p[1-k]-p[k])
    high=grid*min(1-p[k],p[1-k])
    assert low<=quoted+1e-12 and quoted<=high+1e-12
    out.update(lower=low,upper=high,robustPositive=int(10.5*low>.4),
               opposite=int(bits[origin][k]==1 and bits[origin][1-k]==0),
               bothInvalid=int(sum(bits[origin])==0),bothValid=int(sum(bits[origin])==2))
    possible=bits[origin][k]==0 and bits[origin][1-k]==1
    assert possible==(origin in eligible)
    rescue=int(possible and region(case['draws'][origin][1]) is None)
    out.update(at=origin,quoted=quoted,realizable=grid*possible,observed=rescue,
               possible=int(possible),calibration=(quoted-grid*possible)**2)
    if not rescue or origin==23:return out
    # Condition on the observed rescue. Up to the first eligible suffix
    # decision every controller follows the same exact reference history.
    base=update(m,k,0)
    full=update(m,1-k,1)
    full=(full[0],base[1]) if k==1 else (base[0],full[1])
    start=max(origin+1,20)
    for i in range(origin+1,start):
        j=SCOPES.index(ref[i]['decision']['chosenModel'])
        base=update(base,j,bits[i][j])
        full=update(full,j,bits[i][j])
    @lru_cache(2048)
    def next_group(ws,i,forced,j,hit):
        return frozenset(branch(ws,counts(i),forced,j)[((1,1),hit)])
    @lru_cache(2048)
    def choices_for(ws,i):
        return allowed(ws,counts(i),24-i)
    def simulate(arm,draws):
        ws=frozenset({(base,1)})
        rich,shadow=full,base
        gain=0
        old_protect=None
        for i,u in enumerate(draws,start):
            forced=region(u)
            refbest=pref(shadow,counts(i))
            j=refbest if forced is None else forced
            proposal=pref(rich,counts(i))
            if arm=='guard':
                good=choices_for(ws,i)
                if proposal not in good:proposal,=good
            if arm=='legacy':
                if i<22:proposal=refbest
                if i==23 and old_protect is not None:proposal=old_protect
            a=proposal if forced is None else forced
            gain+=bits[i][a]-bits[i][j]
            if arm=='guard':
                assert gain>=-1
                ws=next_group(ws,i,forced,a,bits[i][a])
            if arm=='legacy' and i==22 and a!=j and not bits[i][a]:
                old_protect=pref(update(shadow,j,1),counts(23))
            shadow=update(shadow,j,bits[i][j])
            rich=update(rich,a,bits[i][a])
            if arm=='guard':assert (shadow,gain+1) in ws
        return gain
    score=Counter()
    total=0
    for cells in product(CELLS,repeat=24-start):
        weight=1
        for lo,hi in cells:weight*=hi-lo
        draws=tuple(lo for lo,hi in cells)
        for arm in ('guard','legacy','free'):
            y=simulate(arm,draws)
            score[arm]+=weight*y
            score[arm+'Loss']+=weight*int(y< -1)
        total+=weight
        out['cells']+=1
    for arm in ('guard','legacy','free'):
        run=rows(arm)
        observed=sum(int(r['verdict']['goalAchieved'])-int(b['verdict']['goalAchieved'])
                     for r,b in zip(run[start:],ref[start:]))
        assert observed==simulate(arm,tuple(d[1] for d in case['draws'][start:]))
    assert total==GRID**(24-start) and score['guardLoss']==0
    out.update({k:v/total for k,v in score.items()})
    return out

def analyze():
    _,cases,_=load_cases()
    data=[decompose(c,s) for c in cases[:45] for s in [False,True]]
    results={}
    for cohort in sorted({r['cohort'] for r in data}):
        subset=[r for r in data if r['cohort']==cohort]
        values={k:sum(r.get(k,0) for r in subset) for k in
            ['reads','quoted','lower','upper','robustPositive','bothValid','bothInvalid','opposite','possible','realizable','observed','cells','guard','legacy','free','guardLoss','freeLoss']}
        n=values['reads']
        values['reachablePaths']=sum(bool(r['hindsightWindows']) for r in subset)
        values['timingMisses']=values['reachablePaths']-values['possible']
        values['unreachablePaths']=len(subset)-values['reachablePaths']
        values['hindsightImmediateNetCeiling']=(10.5*((CUTS[2]-CUTS[1])/GRID)-.4)*values['reachablePaths']
        values['readOpportunityMSE']=sum(r.get('calibration',0) for r in subset)/n if n else None
        assert sum(values[x] for x in ('bothInvalid','bothValid','opposite','possible'))==n
        for key in ('quoted','lower','upper','realizable','observed'):
            values[key+'ImmediateNet']=10.5*values[key]-.4*n
        results[cohort]=values
    return dict(cohorts=results,paths=data)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=analyze()
    target=HERE/'diagnostic.json'
    if sys.argv[1:]==['--record']:
        with target.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert json.loads(target.read_bytes())==result
    print(json.dumps(result['cohorts'],indent=2))
