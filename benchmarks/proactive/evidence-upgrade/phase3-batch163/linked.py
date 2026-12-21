"""Exploratory partial identification with shared immutable revisions.

Offline diagnostic only. Each domain instance stays isolated at decision time.
No unselected result or alternative-policy trace enters the feasible set.
"""
from datetime import date,timedelta
from math import fsum
import hashlib,json
from pathlib import Path
from score_native import read,trace,emit,HI,LO


def attribute(a,z,u):
    first=a%2
    selected=first^int(u>=(LO if a>=2 and not z[first] else HI))
    return 10.5*int(z[selected])-.4*int(a>=2)


def compatible(evidence):
    return [(l,r) for l in (False,True) for r in (False,True)
            if all((l,r)[j]==h for j,h in evidence.items())]


def add(label,j,hit):
    if type(hit)!=bool or j not in (0,1) or label.setdefault(j,hit)!=hit:
        raise ValueError('contradictory evidence')


def identify():
    # The registered source and role mapping is public before execution.
    # Read only the identities in the behavior configuration, never inputs.json.
    cfg=read('protocol')
    index={x['key']:x for x in cfg['cases']}
    assert len(index)==len(cfg['cases'])
    records={}
    for k in range(4):
        t=trace(k,'behavior')
        assert t['protocol']==hashlib.sha256((Path(__file__).parent/'protocol.json').read_bytes()).hexdigest()
        assert t['cfg']['mode']=='behavior' and t['panel']==k
        for i,day in enumerate(t['days'][48:],48):
            admission=json.loads(day['admission'])
            p=admission['plan']
            game=p['menu']
            d=game['table'][game['direct']]['actions']
            pi=game['envelope']['probabilities']
            mu=p['lottery']['probabilities']
            assert p['index']==i and fsum(pi)==fsum(mu)==1
            assert all(m==(v+(a==game['direct']))/2 for a,(m,v) in enumerate(zip(mu,pi,strict=True)))
            chosen=p['lottery']['choice']
            assert mu[chosen]>0
            for j,w in enumerate(day['windows']):
                c=index[t['cfg']['streams'][j]]
                assert (c['repeat'],c['order'])==divmod(k,2)
                src=c['source']
                order=c['order']
                stamp=str(date(2026,10,29)+timedelta(days=i-48))
                # Equal source snapshots, date and normalization. Mirroring
                # exchanges columns. The state key omits no revision dimension.
                group=(src,stamp,cfg['sources'][src]['hash'])
                assert k not in records.setdefault(group,{})
                fact=w['fact']
                u=fact['draw']
                assert u==c['draws'][i][1]
                a=game['table'][chosen]['actions'][j]
                proof={}
                add(proof,fact['chosen']^order,fact['hit'])
                if a>=2:add(proof,(a%2)^order,fact['inspected'])
                else:assert fact['inspected'] is None
                assert fact['chosen']==((a%2)^int(u>=(LO if fact['inspected'] is False else HI)))
                def delta(z):
                    bits=z[::-1] if order else z
                    return fsum(v*(attribute(r['actions'][j],bits,u)-attribute(d[j],bits,u))
                                for v,r in zip(pi,game['table'],strict=True) if v)
                records[group][k]=(proof,{z:delta(z) for z in compatible({})})
    assert len(records)==240
    rows=[]
    for (src,stamp,_),panel in sorted(records.items()):
        assert set(panel)==set(range(4))
        seen={}
        for proof,_ in panel.values():
            for j,x in proof.items():add(seen,j,x)
        feasible=[fsum(e[z] for _,e in panel.values()) for z in compatible(seen)]
        separate=[[e[z] for z in compatible(p)] for p,e in panel.values()]
        rows.append(dict(source=src,date=stamp,seen=len(seen),lo=min(feasible),hi=max(feasible),
                         individualLo=fsum(map(min,separate)),individualHi=fsum(map(max,separate))))
    total=lambda k:fsum(x[k] for x in rows)
    active=[x for x in rows if x['hi']>x['lo']+1e-10]
    return dict(posthoc=True,scope='fixed repeated revisions only',individual=[total('individualLo'),total('individualHi')],
                shared=[total('lo'),total('hi')],both=sum(x['seen']==2 for x in rows),
                remaining=sorted(active,key=lambda x:x['lo']-x['hi']))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    try:add({0:True},0,False)
    except ValueError:pass
    else:raise AssertionError('accepted conflicting measurement')
    report=identify()
    # Open independent full-information results only after constructing all bounds.
    official=read('review')
    assert all(abs(x-y)<1e-9 for x,y in zip(report['individual'],official['againstDirect']['feasible'],strict=True))
    lo,hi=report['shared']
    assert lo-1e-9<=official['archiveExpectedDelta']<=hi+1e-9
    assert lo>=report['individual'][0]-1e-9 and hi<=report['individual'][1]+1e-9
    print('Independent',report['individual'],'shared',report['shared'],'paired facts',report['both'],
          'remaining decision-relevant gaps',len(report['remaining']))
    emit('linked',report)
