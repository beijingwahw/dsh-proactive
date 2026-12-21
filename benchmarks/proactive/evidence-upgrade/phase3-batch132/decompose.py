"""Post-hoc attribution using only fixed exogenous files for the oracle.
The coverage calculation integrates native action and inspection draws.
The decomposition is conditional on the logged histories, not OPE.
"""
import sys,json,gzip
from collections import Counter
from pathlib import Path
from math import fsum,isclose
import verify as v

HERE=Path(__file__).resolve().parent
high,low=v.H,v.L


def coverage(c,slot):
    # Probability of full observation when one file is valid. It is the
    # same in both orientations even with cumulative-grid rounding.
    reveal=((1-high)+(1-low))/2
    none=1.
    blank=0.
    contests=0
    distribution=[1.]
    for t,row in enumerate(c['values'][32:]):
        a,b=(0<=x<=1000 for x in row)
        if t%4!=slot:
            blank+=none
        elif a!=b:
            contests+=1
            none*=1-reveal
            distribution=[(1-reveal)*u+reveal*w for u,w in zip(distribution+[0.],[0.]+distribution)]
    assert isclose(none,distribution[0]) and isclose(fsum(distribution),1.)
    return dict(paidDiscordant=contests,meanEvents=contests*reveal,never=none,
        unavailable=blank,distribution=distribution)


def analyze():
    data,spec=v.load()
    score=json.loads((HERE/'scores.json').read_bytes())
    pooled=Counter()
    groups={}
    rows=[]
    for c,r in zip(data['cases'],score['paths'],strict=True):
        assert c['key']==r['key']
        source=r['source']
        path=r['scores']
        with gzip.open(HERE/'traces'/(c['key']+'-guard.json.gz')) as f:g=json.load(f)
        metrics=Counter()
        first=None
        for i,w in enumerate(g['windows'][32:],32):
            a=json.loads(w['receipt'])
            p=a['ranking']
            if a['enable']:
                if first is None and w['result']['winner'] is not None:first=i-32
                continue
            assert (first is None)==(p['events']==0)
            y=[int(0<=x<=1000) for x in c['values'][i]]
            def hit(k):return y[k^int(c['draws'][i][1]>=v.old.HI)]
            guard=hit(p['preferred'])
            direct=hit(p['proposal'])
            frozen=hit(p['reference'])
            adapt=path['adapt']['path'][i][3]
            assert guard==path['guard']['path'][i][3] and frozen==path['frozen']['path'][i][3]
            assert p['events'] or guard==frozen
            bucket='before' if first is None else 'after'
            metrics.update(dict(unpaid=1,guardVsFrozen=guard-frozen,local=guard-direct,
                history=direct-adapt,guardVsAdapt=guard-adapt))
            metrics[bucket+'Windows']+=1
            metrics[bucket+'Local']+=guard-direct
            metrics[bucket+'Veto']+=int(p['preferred']!=p['proposal'])
            metrics[bucket+'Discordant']+=int(y[0]!=y[1])
        assert metrics['guardVsAdapt']==metrics['local']+metrics['history']
        assert metrics['local']==path['guard']['eval']['vetoGain']
        pooled.update(metrics)
        groups.setdefault(str(source),Counter()).update(metrics)
        rows.append(dict(key=c['key'],source=source,firstEvent=first,metrics=metrics,
            offsets=[coverage(c,s) for s in range(4)]))
    totals=[]
    for s in range(4):
        totals.append({k:fsum(row['offsets'][s][k] for row in rows)
            for k in ('paidDiscordant','meanEvents','never','unavailable')})
    return dict(postHoc=True,unit='hits and task counts, fixed file outcomes',
        observed=pooled,sources=groups,coverage=totals,rows=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=analyze()
    path=HERE/'decompose.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(result['observed'],result['coverage'])
