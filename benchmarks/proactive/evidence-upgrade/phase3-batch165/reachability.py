"""Post-hoc ceiling with evaluator-only labels, no policy authority.
Enumerate all *actual* sets of at most two reads, not just the chosen path.
Commutativity of the two conditional likelihood updates is checked below."""
from temporal import score
from grade_value import read,trace,emit
from value_oracle import terminal,replace,base
from itertools import combinations
from math import comb


def panel(k,data,native):
    cases=data['cases'][k::4]
    audit=trace(k,'lookahead')['audit']
    spec=audit['spec']
    start=tuple(map(tuple,spec['weights']))
    assert spec['cells']==base.cells
    items=spec['items']
    assert len(items)==16*len(cases)
    applied=sorted(items.index(s['before']['next']) for s in audit['proof']['steps'])
    def apply(w,i):
        q=items[i]
        v=cases[q['stream']]['values'][q['index']]
        assert q['hit']==(v[q['role']]<=1000)
        return replace(w,q,v[1-q['role']]<=1000)
    def action(masses):
        _,j,first=terminal(masses)
        return (j,tuple(first))
    def value(a):
        return score(cases,dict(choice=a[0],first=a[1]))
    initial=action(start)
    baseline=value(initial)
    assert baseline[0]==native['none']['hits']
    allocations={}
    best={}
    counts=[]
    used=None
    for reads in range(3):
        counts.append(dict(sets=0,changes=0,gains=0,losses=0,integratedGains=0))
        row=counts[-1]
        for index in combinations(range(len(items)),reads):
            w=start
            for i in index:w=apply(w,i)
            a=action(w)
            if reads==2:
                reverse=apply(apply(start,index[1]),index[0])
                assert all(abs(x-y)<1e-11 for u,v in zip(w,reverse,strict=True) for x,y in zip(u,v,strict=True))
                assert a==action(reverse)
            if a not in allocations:allocations[a]=value(a)
            hit,last,integrated=allocations[a]
            stats=dict(indices=list(index),selected=a[0],first=list(a[1]),hits=hit-baseline[0],late=last-baseline[1],
                logical=round(10.5*(hit-baseline[0])-.4*reads,8),
                integrated=round(integrated-baseline[2]-.4*reads,8))
            row['sets']+=1
            row['changes']+=int(a!=initial)
            row['gains']+=int(stats['logical']>0)
            row['losses']+=int(stats['logical']<0)
            row['integratedGains']+=int(stats['integrated']>0)
            for key in ['logical','integrated']:
                if key not in best or stats[key]>best[key][key]:best[key]=stats
            if list(index)==applied:
                assert hit==native['lookahead']['hits']
                assert a[0]==audit['proof']['decision']['choice'] and list(a[1])==audit['proof']['decision']['first']
                for key in ('logical','integrated'):
                    assert abs(stats[key]-native['lookahead'][key]+native['none'][key])<1e-7
                used=stats
        assert row['sets']==comb(len(items),reads)
    assert used is not None
    return dict(used=used,bestWithFutureLabels=best,counts=counts,actions=len(allocations))


def main():
    data=read('inputs')
    rows=[panel(k,data,n) for k,n in enumerate(read('native')['panels'])]
    for k,x in enumerate(rows):
        print(k,'actions',x['actions'],'chosen',x['used']['logical'],'ceiling',
              [x['bestWithFutureLabels'][s][s] for s in ('logical','integrated')])
    emit('reachability',dict(postHoc=True,deploy=False,panels=rows))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
