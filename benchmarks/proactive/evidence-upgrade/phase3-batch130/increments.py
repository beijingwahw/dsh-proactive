"""Separate the native redirect effect from the incremental value of a
paid observation relative to the host's best no-read order at that history.
Use only the forecasts already in each receipt. Never refit the predictor.
"""
import gzip,json,sys,hashlib
from math import fsum
from pathlib import Path
from collections import Counter
HERE=Path(__file__).resolve().parent
HIGH=(19*(2**48)//20)/2**48
LOW=(2**48//20)/2**48


def run():
    cfg=json.loads((HERE/'inputs.json').read_bytes())
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    pool=Counter()
    events=[]
    for c in cfg['cases']:
        with gzip.open(HERE/'traces'/(c['key']+'-adapt.json.gz')) as f:t=json.load(f)
        assert t['key']==c['key'] and t['inputs']==digest
        for i in range(32,96,4):
            w=t['windows'][i]
            a=json.loads(w['receipt'])
            decision=a['retention']
            picked=decision['first']
            ref=decision['preferred']
            pred=a['predictedHits']
            keys=['inspect:'+k for k in a['roles']]
            assert a['enable'] and a['selected']==keys[picked] and a['probabilities']=={'none':0,keys[0]:.5,keys[1]:.5}
            direct=pred['none']
            offered=fsum(a['probabilities'][k]*pred[k] for k in keys)
            y=[int(0<=v<=1000) for v in c['values'][i]]
            u=c['draws'][i][1]/2**48
            def hit(j,paid):
                same=HIGH if not paid or y[j] else LOW
                return y[j if u<same else 1-j]
            paid=hit(picked,True)
            assert paid==int(w['saved']['records'][0]['verdict']['goalAchieved'])
            actual=paid-hit(ref,False)
            redirect=paid-hit(picked,False)
            def integrated(j,buy):
                rate=HIGH if not buy or y[j] else LOW
                return rate*y[j]+(1-rate)*y[1-j]
            counter=integrated(ref,False)
            avg=(integrated(0,True)+integrated(1,True))/2
            fields=dict(queries=1,redirectOnly=redirect,redirectForecast=a['gross']/10.5,
                hostDelta=actual,hostPredicted=pred[a['selected']]-direct,
                expectedDelta=avg-counter,expectedPrediction=offered-direct,
                hostLogical=10.5*actual-a['price'],hostExpectedLogical=10.5*(avg-counter)-a['price'],
                hostForecastLogical=10.5*(offered-direct)-a['price'],
                reordered=int(picked!=ref))
            pool.update(fields)
            events.append(dict(task=a['id'],decision=w['result']['decisionId'],**fields))
    assert pool['queries']==16*len(cfg['cases'])
    return dict(scope='one action, fixed actual history, no policy-return inference',
                totals=pool,events=events)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    print(out['totals'])
    p=HERE/'increments.json'
    if sys.argv[1:]==['--record']:
        with p.open('x') as f:json.dump(out,f,indent=2)
    else:assert not sys.argv[1:] and out==json.loads(p.read_bytes())
