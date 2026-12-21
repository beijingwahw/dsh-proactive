"""Post-hoc numerical sensitivity. Follow the verified PASSIVE prefix for
each alternative grid until its first purchase. This is valid because the
action law is identical until then. No outcomes after divergence used.
"""
import gzip
import json
import sys
import margin
import stop
from verify import HERE,load_cases


def run():
    _,cases,_=load_cases()
    def records(c,arm):
        with gzip.open(HERE/'traces'/(c['key']+'-'+arm+'.json.gz')) as f:
            return json.load(f)['state']['records'][8:]
    def select(gains,pref):
        j=pref if abs(gains[0]-gains[1])<=1e-12 else int(gains[1]>gains[0])
        return j if gains[j]>1e-12 else None
    rows=[]
    for c in cases:
        base=records(c,'passive')
        active=records(c,'active')
        series=[]
        for i,r in enumerate(base):
            g=r['priorDecision']['context']['temporalGoal']
            z=tuple(margin.posterior(c,False) for c in g['counts'])
            d=active[i]['information']['decision']
            saved=None
            if 'temporalPlan' in d['context']:
                assert g['counts']==active[i]['priorDecision']['context']['temporalGoal']['counts']
                saved=[d['context']['predictedGain']['inspect:s'+str(j)] for j in range(2)]
                pick=select(saved,margin.select(z))
                assert d['chosenModel']==('none' if pick is None else 'inspect:s'+str(pick))
            series.append((z,saved))
        rows.append((c['key'],series))
    report={}
    for n in (32,96):
        margin.cell.cache_clear()
        stop.available.cache_clear()
        margin.N=stop.N=n
        residual=0.
        comparisons=0
        changes=[]
        for key,series in rows:
            original=alternative=None
            for i,(z,saved) in enumerate(series):
                if saved is None and alternative is not None:break
                m=stop.plan(z,16-i,False)
                if alternative is None and m['selected'] is not None:alternative=[i,m['selected']]
                if saved is not None:
                    comparisons+=1
                    residual=max(residual,max(abs(x-y) for x,y in zip(m['gains'],saved)))
                    j=select(saved,margin.select(z))
                    if j is not None:original=[i,j]
            if original!=alternative:changes.append(dict(key=key,original=original,alternative=alternative))
        report[str(n)]=dict(maxDifference=residual,quotes=comparisons,changes=changes)
        print(n,comparisons,residual,len(changes),flush=True)
    return dict(postHoc=True,savedIntervals=64,checks=report)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'resolution.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result

