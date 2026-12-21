"""Differential checks against independently grouped physical outcomes.
All draws on either side of each integer cut, including long histories.
"""
from game import *
from verify import HERE, serialize, REPO
import json
import random
import subprocess
import sys

def exercise():
    rng=random.Random(119)
    cases=[]
    lo,hi=GRID//20,19*GRID//20
    draws=[0,lo-1,lo,hi-1,hi,GRID-1]
    labels=('left','right')
    def visit(m,history,worlds,h,past,expand):
        exposure=tuple((sum(x),len(x)) for x in zip(*history[-32:]))
        # Track eviction separately for the independent oracle.
        good=rolling(worlds,tuple(history[-32:]),h) if len(history)+h>32 else allowed(worlds,exposure,h)
        assert good
        proof=dict(remaining=h,worlds=len(worlds),minimum=min(b for _,b in worlds),
            maximum=max(b for _,b in worlds),safe=[labels[j] for j in good])
        cases.append(dict(history=history[:len(history)-len(past)],past=past,h=h,arms=m,expected=proof))
        if h==1 or not expand:return
        for u in draws:
            force=region(u)
            if force is None:j=rng.choice(good)
            else:j=force
            raw=branch(worlds,exposure,force,j)
            for (flags,y),ws in raw.items():
                bits=tuple(map(bool,flags))
                deep=(u in (lo,hi) and bits[j] and y==0)
                visit(m,history+[bits],frozenset(ws),h-1,past+[dict(bits=bits,hit=y==1,choice=j,u=u)],deep)

    for n in (4,5,18,30,31,32,33,47):
        m=(project(initial),)*2
        history=[]
        for i in range(n):
            pair=(rng.choice(PAIRS) if i<n-1 else (0,1))
            history.append(tuple(y!=-1 for y in pair))
            j=rng.randrange(2) if i<n-1 else 0
            m=update(m,j,pair[j])
        visit(list(serialize(None,dict(zip(labels,m))).values()),history,frozenset({(m,1)}),4,[],True)
    tested=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'branches.mjs')],
        cwd=REPO,input=json.dumps(cases).encode()))
    assert tested['comparisons']==len(cases)
    return dict(**tested,historyLengths=sorted({len(c['history']) for c in cases}),
        horizons=sorted({c['h'] for c in cases}),cuts=draws,maxWorlds=max(c['expected']['worlds'] for c in cases),
        zeroMargin=sum(c['expected']['minimum']==0 for c in cases),
        restricted=sum(len(c['expected']['safe'])==1 for c in cases),
        unchanged=sum(any(not all(r['bits']) for r in c['past']) for c in cases))

@lru_cache(20000)
def rolling(ws,history,h):
    counts=tuple((sum(x),len(x)) for x in zip(*history))
    if h==1:return allowed(ws,counts,h)
    if min(b for m,b in ws)<0:return ()
    if min(b for m,b in ws)>=h:return (0,1)
    def holds(j,force):
        groups=branch(ws,counts,force,j)
        return all(rolling(frozenset(w),(history+(flags,))[-32:],h-1) for (flags,y),w in groups.items())
    return tuple(j for j in range(2) if holds(j,None) and holds(0,0) and holds(1,1))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=exercise()
    print(json.dumps(result))
    if sys.argv[1:]==['--record']:
        with (HERE/'branches.json').open('x') as f:json.dump(result,f,indent=2)
    else:assert result==json.loads((HERE/'branches.json').read_bytes())
