"""Independent information-set game for two files with a common action draw.
Only emit states consistent with the selected label and both change bits.
A policy must choose a preference BEFORE the draw and hidden labels.
"""
from functools import lru_cache
from itertools import product
from verify import step, law, forecast, initial, project, GRID, SCOPES

# -1 unchanged, 0 changed but invalid, 1 changed and valid
PAIRS=list(product((-1,0,1),repeat=2))
@lru_cache(100000)
def advance(m,y):
    return step(m,None if y==-1 else y)

def update(m,j,y):
    return tuple(advance(a,y if k==j else -1) for k,a in enumerate(m))

def pref(m,counts):
    # Preserve host order at ranking ties.
    return int(law(*(forecast(a)*((c+1)/(n+2)) for a,(c,n) in zip(m,counts)))[1]>.5)

def counts(t):return ((t,t),)*2
def region(u):return 0 if u<GRID//20 else 1 if u>=19*GRID//20 else None

def branch(worlds,exposure,forced,j):
    # Enumerate physical pairs, then merge those indistinguishable to the policy.
    groups={}
    for z in PAIRS:
        key=(tuple(int(y!=-1) for y in z),z[j])
        for m,b in worlds:
            k=pref(m,exposure) if forced is None else forced
            after=b+int(z[j]==1)-int(z[k]==1)
            groups.setdefault(key,set()).add((update(m,k,z[k]),after))
    return groups

@lru_cache(15000)
def allowed(worlds,exposure,h):
    if any(b<0 for m,b in worlds):return ()
    if all(b>=h for m,b in worlds):return (0,1)
    if h==1:
        return tuple(j for j in range(2) if all(b or pref(m,exposure)==j for m,b in worlds))
    def win(j,forced):
        for (changed,y),ws in branch(worlds,exposure,forced,j).items():
            rates=tuple((c+x,n+1) for (c,n),x in zip(exposure,changed))
            if not allowed(frozenset(ws),rates,h-1):return False
        return True
    if not all(win(j,j) for j in (0,1)):return ()
    return tuple(j for j in (0,1) if win(j,None))

def audit(records,case,origin,t,actions):
    start=max(origin+1,20)
    m=(project(initial),)*2
    for i in range(start):
        j=SCOPES.index(actions[i])
        m=update(m,j,int(0<=case['values'][i][j]<=1000))
    worlds={(m,1)}
    for i in range(start,t):
        forced=region(case['draws'][i][1])
        j=SCOPES.index(actions[i])
        hit=int(0<=case['values'][i][j]<=1000)
        worlds=branch(worlds,counts(i),forced,j)[((1,1),hit)]
    safe=allowed(frozenset(worlds),counts(t),24-t)
    return dict(remaining=24-t,worlds=len(worlds),minimum=min(b for _,b in worlds),
        maximum=max(b for _,b in worlds),safe=[SCOPES[j] for j in safe])
