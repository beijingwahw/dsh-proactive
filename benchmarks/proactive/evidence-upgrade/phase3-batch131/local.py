"""Post hoc, two distinct information sets. The logging audit has no
unselected labels. The local oracle does use both archived outcomes.
Neither estimates the return of a changed policy on a live system.
"""
from pathlib import Path
from math import fsum,prod,isfinite
import gzip,json,sys
import verify as v

HERE=Path(__file__).resolve().parent


def support(rows):
    # Only slot one is randomized in timing. Conditional on its outcome
    # all subsequent choices within that block use the same native laws.
    def summary(ws):
        s=fsum(ws)
        s2=fsum(x*x for x in ws)
        assert s2>0 and all(isfinite(w) and w>=0 for w in ws)
        return dict(n=len(ws),weight=s,squares=s2,maximum=max(ws),ess=s*s/s2,
                    positive=sum(x>0 for x in ws),identifiableFromSample=False)
    def compare(name):
        local,series=[],[]
        for row in rows:
            weights=[]
            for a in row:
                p=a['timing']['probability']
                assert 1/8<=p<=7/8
                target={'uniform':.5,'early':1.,'late':0.}[name]
                t={'none':1-target,'inspect:s0':target/2,'inspect:s1':target/2}
                assert set(a['probabilities'])==set(t)
                key=a['selected']
                assert all(a['probabilities'][k]>0 for k in t)
                weights.append(t[key]/a['probabilities'][key])
            assert len(weights)==16
            local.extend(weights)
            series.append(prod(weights))
        return dict(local=summary(local),trajectory=summary(series) if any(series)
            else dict(n=len(series),positive=0,ess=0,identifiableFromSample=False))
    return {n:compare(n) for n in ('uniform','early','late')}


def evaluate(worlds,state,a,y,tomorrow):
    # Recompute the actual next order under each possible native symbol.
    p=a['retention']
    rank=p['preferred']
    def next_free(read):
        total=0.
        for first in ([0,1] if read else [rank]):
            same=v.L if read and not y[first] else v.H
            for role,pr in ((first,same),(1-first,1-same)):
                seen=[None,None]
                seen[role]=y[role]
                if read:seen[first]=y[first]
                _,w=v.step(worlds,state.copy(),seen)
                k=v.first(v.old.predictor(worlds,w),p['reference'])
                total+=pr*v.expected(tomorrow,k,False)/(1+int(read))
        return total
    now=v.gain(y,rank)
    late=sum(v.expected(tomorrow,j,True) for j in (0,1))/2
    after=next_free(False)
    future=next_free(True)-after
    later=late-after
    diff=now+future-later
    assert -2<=diff<=2
    return now,later,future,diff


def audit():
    data,spec=v.load()
    worlds=v.old.states(False)
    series=[]
    events=[]
    for c in data['cases']:
        with gzip.open(HERE/'traces'/(c['key']+'-timed.json.gz')) as f:t=json.load(f)
        assert t['key']==c['key'] and t['inputs']==v.INPUTS
        windows=t['windows']
        one=[json.loads(w['receipt']) for w in windows[32::4]]
        series.append(one)
        source=next(r['source'] for r in spec['cases'] if r['key']==c['key'])
        state=t['checkpoints'][0]['retention']
        def outcome(i):return [int(0<=x<=1000) for x in c['values'][i]]
        for i,w in enumerate(windows[32:],32):
            a=json.loads(w['receipt'])
            if i%4==0:
                v.check(a['retention']['probabilities'],state['probabilities'])
                t0=a['timing']
                u=t0['projection']
                now,later,future,diff=evaluate(worlds,state,a,outcome(i),outcome(i+1))
                def prob(x):return .5 if abs(x)<=1e-10 else 7/8 if x>0 else 1/8
                p=prob(t0['advantage'])
                raw=prob(u['baseline'])
                assert p==t0['probability']
                events.append(dict(key=c['key'],source=source,task=a['id'],step=i,
                    raw=u['baseline'],adjusted=t0['advantage'],learning=u['future'],
                    now=now,later=later,future=future,actual=diff,probability=p,rawProbability=raw,
                    vsRaw=(p-raw)*diff,vsUniform=(p-.5)*diff,vsLate=p*diff,vsEarly=(p-1)*diff,
                    regret=max(diff,0)-p*diff))
            v.step(worlds,state,w['result']['labels'])
    def aggregate(es):
        keys=['raw','adjusted','learning','now','later','future','actual','vsRaw','vsUniform','vsLate','vsEarly','regret']
        return dict(n=len(es),**{k:fsum(e[k] for e in es) for k in keys},
            flips=sum(e['probability']!=e['rawProbability'] for e in es),
            earlyWins=sum(e['actual']>1e-10 for e in es),lateWins=sum(e['actual']<-1e-10 for e in es),
            rawMse=fsum((e['raw']-e['actual'])**2 for e in es)/len(es),
            adjustedMse=fsum((e['adjusted']-e['actual'])**2 for e in es)/len(es))
    return dict(postHoc=True,policyReturnIdentified=False,
        scope='fixed exogenous outcomes, same timed history up to each block, two slots only, equal logical costs',
        support=support(series),totals=aggregate(events),events=events,
        sources={str(k):aggregate([e for e in events if e['source']==k]) for k in data['eligible']})


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=audit()
    out=HERE/'local.json'
    if sys.argv[1:]==['--record']:
        with out.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,allow_nan=False,indent=2)
    else:assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print(result['totals'])
    print(result['support'])
