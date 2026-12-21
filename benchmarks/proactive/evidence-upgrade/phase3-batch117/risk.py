"""Paired downside on fixed external files, with a shared uniform action tape.
Risk depends on the coupling. Tail losses are not estimated from mean returns.
"""
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from fractions import Fraction
import gzip
import json
import sys
from draws import add, prob, START, POW
from temporal import best, CUT, G
from verify import HERE, load_cases


def describe(masses):
    total=sum(masses.values())
    assert total>0 and all(m>=0 for m in masses.values())
    # Allocate exactly one tenth, splitting atoms at the quantile boundary.
    left=total
    tail=0
    for gain,m in sorted(masses.items()):
        share=min(left,10*m)
        tail+=share*gain
        left-=share
    assert not left
    return dict(mean=float(sum(m*g for g,m in masses.items())/total),
                pLoss=sum(m for g,m in masses.items() if g<0)/total,
                pHarm=sum(m for g,m in masses.items() if g<Fraction(-2,5))/total,
                lowerTenPercent=float(tail/total))


def dist(case):
    # Conditional on actual training. At evaluation start the eligibility
    # check is identical across the pair and the current action is locked.
    y=[tuple(int(0<=z<=1000) for z in r) for r in case['values']]
    with gzip.open(HERE/'traces'/(case['key']+'-first.json.gz')) as f:
        tape=json.load(f)['state']['records']
    s=[START,START]
    for t,r in enumerate(tape[:8]):
        j=int(r['decision']['chosenModel'][1])
        s[j]=add(s[j],t,y[t][j])
    k=1-best([prob(a,8) for a in s])
    assert tape[8]['information']['observation']['scope']=='s'+str(k)
    cut=CUT[1-k]
    weight=cut if k==1 else G-cut
    full=tuple(add(a,8,y[8][j]) for j,a in enumerate(s))
    blind=list(full)
    blind[k]=s[k]
    end=max((i for i in range(9,24) if y[i][0]!=y[i][1]),default=8)
    masses=Counter({0:(G-weight)*POW[15]})

    @lru_cache(60000)
    def advance(a,j,t):
        return add(a,t,y[t][j])

    def walk(t,a,b,c,d,num,gain):
        if t>end:
            masses[gain]+=num*POW[24-t]
            return
        x=CUT[best([prob(a,t),prob(b,t)])]
        z=CUT[best([prob(c,t),prob(d,t)])]
        # [0,min) both use file 0, [max,G) both use 1. The middle
        # interval, when present, is the only source of distinct actions.
        l,h=min(x,z),max(x,z)
        aa,bb,cc,dd=advance(a,0,t),advance(b,1,t),advance(c,0,t),advance(d,1,t)
        walk(t+1,aa,b,cc,d,num*l,gain)
        walk(t+1,a,bb,c,dd,num*(G-h),gain)
        if x>z:walk(t+1,aa,b,c,dd,num*(x-z),gain+y[t][0]-y[t][1])
        if z>x:walk(t+1,a,bb,cc,d,num*(z-x),gain+y[t][1]-y[t][0])

    walk(9,*full,*blind,weight,0)
    advance.cache_clear()
    assert sum(masses.values())==POW[16]
    return masses


def profile(masses):
    return describe({Fraction(105*g-4,10):n for g,n in masses.items()})


def evaluate():
    assert describe({Fraction(-2):1,Fraction(1):19})['lowerTenPercent']==-.5
    base=json.loads((HERE/'draws.json').read_bytes())
    cases=[c for c in load_cases()[1] if c['cohort'].startswith('timeout-')]
    totals={}
    paths=[]
    with ProcessPoolExecutor(max_workers=4) as pool:
        for r,c,m in zip(base['paths'],cases,pool.map(dist,cases),strict=True):
            assert c['key']==r['key']
            assert sum(g*n for g,n in m.items())==int(r['firstNumerator'])
            totals.setdefault(c['cohort'],Counter()).update(m)
            paths.append(dict(key=c['key'],cohort=c['cohort'],massByHitDelta={str(k):str(v) for k,v in sorted(m.items())},
                              **profile(m)))
    groups={k:profile(v) for k,v in totals.items()}
    return dict(scope='Post hoc. First minus passive. Equal path weights within scale, fixed training, identical evaluation uniforms, no CPU or wall. Loss includes read cost. Harm means fewer later goals.',
                denominatorPerPath=str(POW[16]),cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'risk.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print(result['cohorts'])
