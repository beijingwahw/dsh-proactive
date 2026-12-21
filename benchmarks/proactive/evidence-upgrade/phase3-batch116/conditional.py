"""Exact post hoc integration over the action draw at purchase and all draws after.
The pre-purchase history (including training) is held fixed. Once the read
is bought or declined neither policy may read again. No CPU or elapsed charges.
"""
import gzip
import json
import sys
from functools import lru_cache
from verify import HERE, load_cases
from temporal import CUT, G, model, best, evidence

@lru_cache(200000)
def forecast(events,t):
    return model(events,t,'safe')['forecast']


def integrate(case,observed,extended):
    with gzip.open(HERE/'traces'/(case['key']+'-passive.json.gz')) as f:
        tape=json.load(f)['state']['records']
    bits=[[int(0<=v<=1000) for v in row] for row in case['values']]
    base=[((),())]
    def add(hist,j,t):
        return (hist[0]+((t,bits[t][0]),),hist[1]) if j==0 else (hist[0],hist[1]+((t,bits[t][1]),))
    def cut(hist,t):
        return CUT[best([forecast(h,t) for h in hist])]
    for i,r in enumerate(tape):
        j=int(r['decision']['chosenModel'][1])
        if i>=8:
            assert j==int(case['draws'][i][1]>=cut(base[-1],i))
        base.append(add(base[-1],j,i))

    @lru_cache(185000)
    def total(hist,t):
        if t==24:return 0
        c=cut(hist,t)
        value=0
        for j,mass in enumerate([c,G-c]):
            value+=mass*(bits[t][j]*G**(23-t)+total(add(hist,j,t),t+1))
        return value

    seen={}
    def compare(at,scope):
        k=str(at)+'/'+str(scope)
        if k in seen:return k
        t=8+at
        hist=base[t]
        c=cut(hist,t)
        # The only difference between arms is whether an extra label
        # can change later decisions. Omit the cancelling same-action terms.
        j=1-scope
        w=c if j==0 else G-c
        denom=G**(24-t)
        hidden=add(hist,j,t)
        full=add(hidden,scope,t)
        improvement=total(full,t+1)-total(hidden,t+1)
        identical=observed['blind']['actions'][at]==scope
        q=observed['interventions'][2*at+scope]
        assert q['extra'] is not identical
        seen[k]=dict(duplicate=identical,duplicateProbability=1-w/G,extraWeight=str(w),
               hitDifferenceNumerator=str(w*improvement),denominator=str(denom),
               expectedNet=10.5*w*improvement/denom-.4,conditionalOnExtra=10.5*improvement/G**(23-t)-.4,
               observedNet=q['net'])
        return k
    hs=[compare(r['at'],r['scope']) if r else None for r in extended['firstPositive']] if extended else None
    policy=observed['chosen']
    actual=compare(policy['at'],policy['scope']) if policy else None
    missed=[compare(q['at'],q['scope']) for q in observed['interventions']
            if q['net']>0] if extended else []
    # Cover the entire calibrated grid, including choices that failed
    # on the observed tape. A favorable outcome is not an inclusion rule.
    if case['cohort']=='timeout-calibrated':
        for t in range(15):
            for scope in (0,1):compare(t,scope)
    total.cache_clear()
    forecast.cache_clear()
    model.cache_clear()
    evidence.cache_clear()
    return dict(cohort=case['cohort'],key=case['key'],original=actual,horizons=hs,positiveInHindsight=missed,values=seen)


def evaluate():
    _,cases,_=load_cases()
    cont={p['key']:p for p in json.loads((HERE/'continuation.json').read_bytes())['paths']}
    records=json.loads((HERE/'opportunities.json').read_bytes())['paths']
    data=[]
    for case,row in zip(cases,records,strict=True):
        assert row['key']==case['key']
        if case['key'] in cont or row['chosen']:
            data.append(integrate(case,row,cont.get(case['key'])))
    summary={}
    for h in range(5):
        batch=[p['values'][p['horizons'][h]] for p in data if p['horizons'] and p['horizons'][h]]
        summary[str(h+1)]=dict(count=len(batch),**{k:sum(x[k] for x in batch)
            for k in ('duplicate','duplicateProbability','expectedNet','observedNet')})
    positive=[p['values'][k] for p in data for k in p['positiveInHindsight']]
    cells=[q for p in data if p['cohort']=='timeout-calibrated' for q in p['values'].values()]
    assert len(cells)==270
    full=dict(size=len(cells),positive=sum(q['expectedNet']>0 for q in cells),
              extraPositive=sum(q['conditionalOnExtra']>0 for q in cells),
              missed=sum(q['expectedNet']>0 and q['observedNet']<0 for q in cells))
    return dict(calibrated=full,interpretation='post hoc. Draw-integrated conditional tails on fixed trajectories. Hindsight-positive rows are selected on realized outcomes. Do not pool interventions as realizable return.',
        positiveCount=len(positive),stillPositive=sum(x['expectedNet']>0 for x in positive),
        publicFixedPrefix=summary,paths=data)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    data=evaluate()
    out=HERE/'conditional.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f: json.dump(data,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==data
    print(data['publicFixedPrefix'],data['positiveCount'],data['stillPositive'])
