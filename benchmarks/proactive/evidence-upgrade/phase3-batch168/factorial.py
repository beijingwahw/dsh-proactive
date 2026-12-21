"""Paired contrasts. The four panels share tasks and are not iid trials."""
from math import fsum
from grade_factorial import read,emit,trace
from factorial_oracle import MATCH,PAID

CONTRASTS={
    'primary':{'reconcile':1,'unpaid':-1},
    'total':{'reconcile':1,'passive':-1},
    'exploration':{'unpaid':1,'passive':-1},
    'fee':{'masked':1,'unpaid':-1},
    'release':{'reconcile':1,'masked':-1},
    'releaseWithUpdate':{'both':1,'learn':-1},
    'update':{'learn':1,'masked':-1},
    'updateWithRelease':{'both':1,'reconcile':-1},
    'interaction':{'both':1,'learn':-1,'reconcile':-1,'masked':1}}
FIELDS=('hits','last','logical','late','net','integrated','jointBrier','rescueBrier')

def panel(k,stats,actions):
    witnesses={}
    for m in MATCH:
        traj=trace(k,m)
        witnesses[m]=[(i,d['witness']) for i,d in enumerate(traj['days']) if d['witness']]
        assert len(witnesses[m])==stats[m]['audits']<=int(m in PAID)
        n=len(traj['cfg']['streams'])
        assert len(actions[m])==32
        for a in actions[m]:
            assert sum(a['hits'])-sum(a['reference'])==a['benefits'][a['selected']]
        hits=sum(sum(a['hits']) for a in actions[m])
        assert hits==stats[m]['hits']
        assert stats[m]['logical']==(105*hits-22*n*32-4*(32+len(witnesses[m])))/10
    w=witnesses['reconcile']
    assert all(witnesses[m]==w for m in PAID)
    contrasts={}
    for label,coeff in CONTRASTS.items():
        assert sum(coeff.values())==0
        diff={f:fsum(stats[m][f]*c for m,c in coeff.items()) for f in FIELDS}
        if len(coeff)==2:
            a,b=coeff
            pairs=list(zip(actions[a],actions[b],strict=True))
            changes=[64+i for i,(l,r) in enumerate(pairs) if l['selected']!=r['selected']]
            outcomes=[64+i for i,(l,r) in enumerate(pairs) if l['hits']!=r['hits']]
            assert set(outcomes)<=set(changes)
            if label not in ('total','exploration'):
                assert not changes or (w and changes[0]>=w[0][0])
            diff.update(changes=changes,outcomes=outcomes)
        contrasts[label]=diff
    for f in FIELDS:
        def value(key):return contrasts[key][f]
        assert abs(value('total')-value('exploration')-value('primary'))<1e-8
        assert abs(value('primary')-value('release')-value('fee'))<1e-8
        assert abs(value('interaction')-value('updateWithRelease')+value('update'))<1e-8
    assert abs(contrasts['fee']['logical']+.4*len(w))<1e-8
    assert not contrasts['fee']['changes']
    return dict(receipt=w[0][1] if w else None,day=w[0][0] if w else None,contrasts=contrasts)

def main():
    scores=read('native')
    rows=[panel(k,s,a) for k,(s,a) in enumerate(zip(scores['panels'],scores['decisions'],strict=True))]
    summary={}
    for label,coeff in CONTRASTS.items():
        values=[p['contrasts'][label] for p in rows]
        delta={f:round(fsum(p[f] for p in values)/(4 if f.endswith('Brier') else 1),10) for f in FIELDS}
        delta['omitPanel']=[round(delta['logical']-p['logical'],8) for p in values]
        if len(coeff)==2:
            delta.update(changes=sum(len(p['changes']) for p in values),outcomes=sum(len(p['outcomes']) for p in values))
        summary[label]=delta
        print(label,delta['logical'],delta['omitPanel'],delta.get('changes'))
    emit('factorial',dict(panels=rows,summary=summary,paired=True,populationAdvantage=None))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
