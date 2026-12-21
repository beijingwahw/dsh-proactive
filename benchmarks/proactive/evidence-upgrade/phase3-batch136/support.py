"""Support audit using only labels actually visible after each native action.
The full-history return of a changed policy remains unidentified here.
"""
import gzip,json,sys
from math import fsum,isfinite
from pathlib import Path
HERE=Path(__file__).resolve().parent
HIGH=(19*(2**48)//20)/2**48

def event(a,r):
    assert a['version']=='paired-continuation.v1/tree'
    assert not a['enable'] and r['attempts']==0 and a['selected']=='none'
    assert a['probabilities']['none']==1 and r['sources']==[r['decisionId']]
    labels=r['labels']
    assert len(labels)==2 and sum(type(y)==bool for y in labels)==1 and None in labels
    role=1-labels.index(None)
    j=a['roles'].index(a['ordered'][0])
    behavior=[a['actionLaw']['base'][s] for s in a['roles']]
    assert behavior[j]==HIGH and behavior[1-j]==1-HIGH
    assert all(isfinite(x) and x>0 for x in behavior)
    target=behavior[::-1]
    w=target[role]/behavior[role]
    assert 0<w<=HIGH/(1-HIGH)
    alternatives=[]
    for bit in (0,1):
        y=[bit if v is None else int(v) for v in labels]
        alternatives.append(fsum((target[k]-behavior[k])*y[k] for k in range(2)))
    return dict(context=a['retention'],continuation=a['continuation'],task=a['id'],decision=r['decisionId'],prior=r['priorId'],observed=role,
        observedHit=labels[role],behavior=behavior,target=target,weight=w,
        low=min(alternatives),high=max(alternatives))


def report(events,paid=False):
    s=fsum(e['weight'] for e in events)
    s2=fsum(e['weight']**2 for e in events)
    lo,hi=[fsum(e[k] for e in events) for k in ('low','high')]
    return dict(n=len(events),events=events,minBehavior=.125 if paid else 1-HIGH,maxPossibleWeight=7 if paid else HIGH/(1-HIGH),
        weightSum=s,weightSquares=s2,ess=s*s/s2 if s2 else 0,
        observedMax=max((e['weight'] for e in events),default=None),
        hitBounds=[lo,hi],netBounds=[10.5*lo,10.5*hi],signIdentified=lo>1e-12 or hi< -1e-12,
        fullPolicyIdentified=False)


def inspection(a,r):
    # No reading of unrevealed labels. Bound all completions, using the
    # verified native action law and three future binary hit opportunities.
    assert a['version']=='paired-continuation.v1/tree' and r['attempts']==1
    behavior=[a['probabilities']['inspect:'+s] for s in a['roles']]
    p=a['continuation']['probability']
    assert behavior==[p,1-p] and p in (.125,.5,.875)
    target=behavior[::-1]
    j=a['roles'].index(a['ordered'][0])
    assert a['selected']=='inspect:'+a['roles'][j]
    w=target[j]/behavior[j]
    assert 0<w<=7 and a['probabilities']['none']==0
    low=(2**48//20)/2**48
    assert a['actionLaw']['base'][a['roles'][j]]==HIGH
    assert a['actionLaw']['redirect'][a['roles'][j]]==low
    def gain(y):
        def hit(k):
            same=HIGH if y[k] else low
            return same*y[k]+(1-same)*y[1-k]
        return fsum((target[k]-behavior[k])*hit(k) for k in (0,1))
    assert type(r['labels'][j])==bool
    values=[gain([bit if label is None else int(label) for label in r['labels']]) for bit in (0,1)]
    return dict(context=a['retention'],continuation=a['continuation'],observed=j,labels=r['labels'],
        task=a['id'],decision=r['decisionId'],prior=r['priorId'],query=r['queryId'],
        behavior=behavior,target=target,weight=w,low=min(values),high=max(values))


def audit():
    cfg=json.loads((HERE/'inputs.json').read_bytes())
    changed,skip,paid=[],[],[]
    for case in cfg['cases']:
        with gzip.open(HERE/'traces'/(case['key']+'-tree.json.gz')) as f:t=json.load(f)
        assert t['key']==case['key'] and len(t['windows'])==96
        for w in t['windows'][32:]:
            a=json.loads(w['receipt'])
            if a['enable']:
                paid.append(inspection(a,w['result']))
                skip.append(dict(task=a['id'],context=a['retention'],behavior=a['probabilities'],target={'none':1}))
                continue
            ctx=a['retention']
            row=event(a,w['result'])
            assert ctx['preferred']==a['roles'].index(a['ordered'][0])
            if ctx['preferred']!=ctx['reference']:changed.append(row)

    flip=report(paid,True)
    span=fsum(3*abs(e['target'][0]-e['behavior'][0]) for e in paid)
    lo,hi=flip['hitBounds']
    flip.update(blockHitBounds=[lo-span,hi+span],blockReturnRange=[-9.2,32.8],
        blockSignIdentified=lo-span>1e-12 or hi+span< -1e-12)
    return dict(scope='single change on tree histories, target minus behavior. Paid bounds include separate three-step continuation envelope.',
        assumption='fixed exogenous label pair, common action and verification costs, logical net only',
        returnPerUnpaidWindow=[-2.2,8.3],returnPerPaidWindow=[-2.6,7.9],training=report(changed),reverse=flip,
        noRead=dict(supported=False,events=skip,fullPolicyIdentified=False),
        omitMemory=dict(randomized=False,fullPolicyIdentified=False))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    out=audit()
    for k in ('training','reverse','noRead'):print(k,{a:b for a,b in out[k].items() if a!='events'})
    file=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(out,f,indent=2)
    else:assert not sys.argv[1:] and out==json.loads(file.read_bytes())
