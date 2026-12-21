"""Support audit using only labels actually visible after each native action.
The full-history return of a changed policy remains unidentified here.
"""
import gzip,json,sys
from math import fsum,isfinite
from pathlib import Path
HERE=Path(__file__).resolve().parent
HIGH=(19*(2**48)//20)/2**48

def event(a,r):
    assert a['version']=='paired-advantage.v1/calibrated'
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
    return dict(context=a['retention'],reserve=a['reserve'],task=a['id'],decision=r['decisionId'],prior=r['priorId'],observed=role,
        observedHit=labels[role],behavior=behavior,target=target,weight=w,
        low=min(alternatives),high=max(alternatives))


def report(events):
    s=fsum(e['weight'] for e in events)
    s2=fsum(e['weight']**2 for e in events)
    lo,hi=[fsum(e[k] for e in events) for k in ('low','high')]
    return dict(n=len(events),events=events,minBehavior=1-HIGH,maxPossibleWeight=HIGH/(1-HIGH),
        weightSum=s,weightSquares=s2,ess=s*s/s2 if s2 else 0,
        observedMax=max((e['weight'] for e in events),default=None),
        hitBounds=[lo,hi] if events else None,netBounds=[10.5*lo,10.5*hi] if events else None,signIdentified=lo>1e-12 or hi< -1e-12,
        fullPolicyIdentified=False)


def audit():
    cfg=json.loads((HERE/'inputs.json').read_bytes())
    changed,skip,declined=[],[],[]
    coupled=[]
    for case in cfg['cases']:
        with gzip.open(HERE/'traces'/(case['key']+'-calibrated.json.gz')) as f:t=json.load(f)
        assert t['key']==case['key'] and len(t['windows'])==96
        lo=hi=0
        for w in t['windows'][32:]:
            a=json.loads(w['receipt'])
            b=a['reserve']
            if a['enable']:
                assert a['probabilities']=={'none':0,'inspect:s0':.5,'inspect:s1':.5}
                skip.append(dict(task=a['id'],context=a['retention'],behavior=a['probabilities'],target={'none':1}))
                continue
            row=event(a,w['result'])
            assert b['preferred']==a['roles'].index(a['ordered'][0])
            if b['preferred']!=b['reference']:
                changed.append(row)
                # Opposite orders plus a common native random draw exchange
                # the two actual actions. The other hit is unknown in [0,1].
                lo+=int(row['observedHit'])-1
                hi+=int(row['observedHit'])
            elif b['proposal']!=b['reference']:declined.append(row)
            assert -4<=lo==w['result']['debit']['after']['remaining']-4
        coupled.append(dict(key=case['key'],low=lo,high=hi))
    return dict(scope='local target minus logged order. Coupled bounds are logged minus frozen on the same draws.',
        assumption='exogenous files, same schedule and draws, same costs, logical net only',
        returnPerUnpaidWindow=[-2.2,8.3],training=report(changed),proposal=report(declined),
        noRead=dict(supported=False,events=skip,fullPolicyIdentified=False),
        coupled=coupled,exactGainIdentified=False)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    out=audit()
    for k in ('training','proposal','noRead'):print(k,{a:b for a,b in out[k].items() if a!='events'})
    file=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(out,f,indent=2)
    else:assert not sys.argv[1:] and out==json.loads(file.read_bytes())
