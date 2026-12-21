"""Check the whole two-window suffix under exogenous paired draws.
The reference controller sees only its own outcome, including after a
redirect. The extra controller is separately conditioned. No paid label
can directly change a verified goal in this evaluator.
"""
from collections import Counter
from itertools import product
import gzip
import json
import sys
from verify import HERE, SCOPES, GRID, check, load_cases, forecast, initial, project, step, law

CUT=(GRID//20,GRID*19//20)
INTERVALS=list(zip((0,*CUT),(*CUT,GRID)))
GRID2=GRID**2


def outcome_proof():
    # Include every binary reference preference and extra preference,
    # independent final preferences for all worlds, hidden validity and
    # common draws. The protected branch has a fixed prediction only in
    # the single possible world in which the one saved goal could be lost.
    count=violations=unprotected=0
    def draw(preferred,u):return int(u>=CUT[1-preferred])
    for start in product(range(2),repeat=4):
        ref,extra,finalBlind,finalRich=start
        for labels in product((0,1),repeat=4):
            for (lo,hi),(left,right) in product(INTERVALS,repeat=2):
                j,k=draw(ref,lo),draw(extra,lo)
                assert j==draw(ref,hi-1) and k==draw(extra,hi-1)
                b,a=draw(finalBlind,left),draw(finalRich,left)
                assert b==draw(finalBlind,right-1) and a==draw(finalRich,right-1)
                margin=1+labels[k]-labels[j]
                free=margin+labels[2+a]-labels[2+b]
                unprotected+=free<0
                # When the reference lost, even an arbitrary last action
                # is safe. Test both possibilities, including prediction ties.
                allowed=(b,) if j!=k and not labels[k] and labels[j] else (0,1)
                for action in allowed:
                    count+=1
                    violations+=margin+labels[2+action]-labels[2+b]<0
    assert count>0 and violations==0 and unprotected>0
    return dict(comparisons=count,violations=violations,freeCounterexamples=unprotected)


def rankings(models,n):
    p=[forecast(m)*((n+1)/(n+2)) for m in models]
    cut=int(law(*p)[0]*GRID)
    assert cut in CUT
    return cut


def update(models,y,j):
    return tuple(step(m,y[j] if i==j else None) for i,m in enumerate(models))


def contrast(base,extra,y,z,u,v):
    j=int(u>=rankings(base,22))
    k=int(u>=rankings(extra,22))
    blind=rankings(update(base,y,j),23)
    rich=rankings(update(extra,y,k),23)
    guard=rich
    if j!=k and not y[k]:
        # Use no hidden value: only the possibility of a reference success.
        guard=rankings(update(base,(1,1),j),23)
    a=int(v>=blind)
    b=int(v>=rich)
    c=int(v>=guard)
    diff=y[k]-y[j]
    return (j,k,a,b,c,diff+z[b]-z[a],diff+z[c]-z[a])


def analyze(case,paired):
    def tape(arm):
        with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as f:
            return json.load(f)['state']['records']
    actions=lambda rows:[int(r['decision']['chosenModel'][1]) for r in rows]
    ref=tape('reference')
    p=paired['pairs']
    assert paired['key']==case['key']
    if not p['rescue'] or p['at']>=14:
        # If bought on the penultimate task, integrate one remaining action.
        if not p['rescue'] or p['at']==15:
            assert not p['later'] and not p['freeLater']
            return None
    origin=8+p['at']
    bits=[tuple(int(0<=z<=1000) for z in row) for row in case['values']]
    base=extra=(project(initial),)*2
    for i,r in enumerate(ref[:max(22,origin+1)]):
        chosen=int(r['decision']['chosenModel'][1])
        j=chosen
        if i==origin:
            j=int(r['decision']['context']['referenceAction']['scope'][1])
            assert j!=chosen and bits[i][j]==0 and bits[i][chosen]==1
        base=update(base,bits[i],j)
        extra=update(extra,bits[i],j) if i!=origin else tuple(step(m,bits[i][k]) for k,m in enumerate(extra))
    def solve(y,z,u,v):
        if origin<22:return contrast(base,extra,y,z,u,v)
        k=int(v>=rankings(base,23))
        a=int(v>=rankings(extra,23))
        j=actions(ref)[22]
        return j,j,k,a,a,z[a]-z[k],z[a]-z[k]
    y,z=bits[-2:]
    g,f,b=[actions(tape(k)) for k in ['guard','free','reference']]
    expected=(b[22],g[22],b[23],f[23],g[23],p['freeLater'],p['later'])
    assert solve(y,z,case['draws'][22][1],case['draws'][23][1])==expected
    counts=Counter()
    adverse=0
    for (lo,hi),(left,right) in product(INTERVALS,repeat=2):
        actual=solve(y,z,lo,left)
        assert actual==solve(y,z,hi-1,right-1)
        counts[actual[-2:]]+=(hi-lo)*(right-left)
        for x in product([0,1],repeat=2):
            if origin==22 and x!=y:continue
            for w in product([0,1],repeat=2):
                row=solve(x,w,lo,left)
                assert row[-1]>=-1
                adverse+=row[-2]<-1
                j,k=row[:2]
                if j!=k:
                    other=list(x)
                    other[j]=1-x[j]
                    assert solve(tuple(other),w,lo,left)[4]==row[4]
    assert sum(counts.values())==GRID2
    stats={}
    for i,name in enumerate(['free','guard']):
        mean=sum(pair[i]*mass for pair,mass in counts.items())/GRID2
        stats[name]=dict(later=mean,netVsPassive=10.5*(1+mean)-.4,
            pGoalShortfall=sum(m for pair,m in counts.items() if pair[i]<-1)/GRID2,
            pGiveBack=sum(m for pair,m in counts.items() if pair[i]<0)/GRID2)
    return dict(key=case['key'],cohort=case['cohort'],block=case.get('block'),at=p['at'],
        distribution={str(a)+'/'+str(b):str(m) for (a,b),m in sorted(counts.items())},
        freeAdverseSuffixes=adverse,**stats)


def evaluate():
    sp,cases,_=load_cases()
    recorded=json.loads((HERE/'scores.json').read_bytes())
    rows=[v for c,r in zip(cases,recorded['paths'],strict=True) if (v:=analyze(c,r))]
    groups={}
    for name in recorded['cohorts']:
        sub=[r for r in rows if r['cohort']==name]
        groups[name]=dict(eligible=len(sub),guardLater=sum(r['guard']['later'] for r in sub),
            freeLater=sum(r['free']['later'] for r in sub),counterexamples=sum(r['freeAdverseSuffixes'] for r in sub))
    return dict(scope='Fixed purchases and histories, integrate final one or two action draws. A rescue is required. No CPU or wall charges. Counterexamples use alternative outcomes.',
        logic=outcome_proof(),massPerEligible=str(GRID2),cohorts=groups,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    target=HERE/'suffix.json'
    if sys.argv[1:]==['--record']:
        with target.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(target.read_bytes())==result
    print(result['logic'],result['cohorts'])
