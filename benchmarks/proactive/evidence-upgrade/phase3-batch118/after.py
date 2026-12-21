"""Resample everything from purchase onward by grid integration.
Hold fixed the prior training, stopping time and external revisions. Until
the final two windows both policies take the same actions after a rescue.
"""
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
import gzip
import json
import sys
from suffix import HERE, SCOPES, GRID, INTERVALS, CUT, load_cases, rankings, contrast, check
from verify import forecast, initial, condition, KEEP, law


def advance(m,y):
    if y is not None:m=condition(m,y)
    state,s,f,w=m
    z=state[0]+state[2]+state[4]
    o=state[1]+state[3]+state[5]
    out=[]
    for i,c in enumerate([63/64,1/64,.5]):
        no=KEEP*state[2*i]+z*(1-KEEP)/3
        yes=KEEP*state[2*i+1]+o*(1-KEEP)/3
        out.extend([no*c+yes*(1-c),yes*c+no*(1-c)])
    return tuple(out),s,f,w*KEEP+.5*(1-KEEP)


def analyze(item):
    c,r=item
    assert c['key']==r['key']
    key=c['key']
    t=r['pairs']['at']
    if t is None:return dict(key=key,cohort=c['cohort'],at=None,rescue=0.,guard=0.,free=0.,early=0.)
    with gzip.open(HERE/'traces'/(key+'-reference.json.gz')) as f:
        tape=json.load(f)['state']['records']
    bits=[tuple(int(0<=z<=1000) for z in row) for row in c['values']]
    origin=8+t
    m=[advance(initial,None)]*2
    for i in range(origin+1):
        d=tape[i]['priorDecision']
        check([forecast(s) for s in m],[d['context']['conditionalPredictions'][x] for x in SCOPES])
        cut=rankings(m,i)
        assert cut==int(GRID*d['behaviorProbabilities']['s0'])
        if i<origin:
            j=int(c['draws'][i][1]>=cut)
            assert tape[i]['decision']['chosenModel']==SCOPES[j]
            m=[advance(a,bits[i][j] if j==k else None) for k,a in enumerate(m)]
    target=int(cut==CUT[0])
    alt=1-target
    assert tape[origin]['information']['observation']['scope']==SCOPES[target]
    possible=bits[origin][target]==0 and bits[origin][alt]==1
    # Outside the redirect interval, the paid read is never used for
    # the experimental suffix; all contributions cancel except price.
    saved=(CUT[1]-CUT[0]) if possible else 0
    result=dict(key=key,cohort=c['cohort'],at=t,rescue=saved/GRID,guard=0.,free=0.,early=0.)
    if not saved or origin==23:return result
    base=tuple(advance(a,0 if k==target else None) for k,a in enumerate(m))
    extra=tuple(advance(a,bits[origin][k]) for k,a in enumerate(m))
    joint=Counter()
    @lru_cache(60000)
    def move(s,j,i,seen):return advance(s,bits[i][j] if seen else None)
    def next_pair(state,j,i):
        return tuple(move(s,k,i,k==j) for k,s in enumerate(state))
    @lru_cache(50000)
    def value(state,i):
        cut=rankings(state,i)
        val=cut*bits[i][0]+(GRID-cut)*bits[i][1]
        if i==23:return val
        return val*GRID**(23-i)+sum(p*value(next_pair(state,j,i),i+1) for j,p in enumerate([cut,GRID-cut]))
    def walk(b,e,i,mass):
        if i==23:
            for (u,v) in INTERVALS:
                diff=bits[i][int(u>=rankings(e,i))]-bits[i][int(u>=rankings(b,i))]
                joint[(diff,diff)]+=mass*(v-u)
        elif i==22:
            for (u,l),(v,h) in product_intervals:
                j,k=int(u>=rankings(b,i)),int(u>=rankings(e,i))
                original=next_pair(b,j,i)
                proposed=next_pair(e,k,i)
                guard=rankings(proposed,23)
                if j!=k and not bits[i][k]:
                    virtual=tuple(advance(a,1 if aidx==j else None) for aidx,a in enumerate(b))
                    guard=rankings(virtual,23)
                before=bits[i][j]+bits[23][int(v>=rankings(original,23))]
                free=bits[i][k]+bits[23][int(v>=rankings(proposed,23))]
                actual=bits[i][k]+bits[23][int(v>=guard)]
                assert actual>=before-1
                joint[(free-before,actual-before)]+=mass*(l-u)*(h-v)
        else:
            cut=rankings(b,i)
            for j,p in enumerate([cut,GRID-cut]):
                walk(next_pair(b,j,i),next_pair(e,j,i),i+1,mass*p)
    product_intervals=[(a,b) for a in INTERVALS for b in INTERVALS]
    walk(base,extra,origin+1,saved)
    denom=GRID**(24-origin)
    assert sum(joint.values())==saved*GRID**(23-origin)
    # Hypothetical unrestricted full label from the first successor.
    # Uses realized action feedback on each branch and has no safety claim.
    totalEarly=saved*(value(extra,origin+1)-value(base,origin+1))
    value.cache_clear()
    move.cache_clear()
    return dict(result,denominator=str(denom),earlyNumerator=str(totalEarly),early=totalEarly/denom,
        guard=sum(b*p for (a,b),p in joint.items())/denom,
        free=sum(a*p for (a,b),p in joint.items())/denom,
        jointMassOnRescue={str(a)+'/'+str(b):str(v) for (a,b),v in sorted(joint.items())})


def evaluate():
    data=json.loads((HERE/'scores.json').read_bytes())
    with ProcessPoolExecutor(max_workers=3) as pool:
        rows=list(pool.map(analyze,zip(load_cases()[1][:45],data['paths'][:45],strict=True)))
    groups={}
    for k in sorted({r['cohort'] for r in rows}):
        sub=[r for r in rows if r['cohort']==k]
        m={x:sum(p[x] for p in sub) for x in ['rescue','guard','free','early']}
        m['logicalNetVsPassive']=10.5*(m['rescue']+m['guard'])-.4*sum(p['at'] is not None for p in sub)
        groups[k]=m
    return dict(scope='Post hoc, fixed history to purchase. Resample all actions starting with purchase. Rescue counts current goals; guard, free and early count incremental later goals. Early immediately exposes the label following verified rescue.',
        paths=rows,cohorts=groups)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=evaluate()
    target=HERE/'after.json'
    if sys.argv[1:]==['--record']:
        with target.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(target.read_bytes())==result
    print(result['cohorts'])
