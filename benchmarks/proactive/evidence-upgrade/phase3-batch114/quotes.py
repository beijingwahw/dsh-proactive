"""Score the original quote on exactly the windows it priced.
The comparison with no read uses separately executed trajectories,
not the expected value of a counterfactual policy estimated from one log.
"""
import gzip
import json
import sys
from verify import HERE, load_cases, check
from design import witness


def compare(case):
    def load(arm):
        with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as stream:
            trace=json.load(stream)
        rows=trace['state']['records']
        assert all(r['verdict']['goalAchieved']==(0<=case['values'][i][int(r['decision']['chosenModel'][1:])]<=1000)
                   for i,r in enumerate(rows))
        return trace['receipts'],rows
    receipts,actual=load('responsive')
    _,blind=load('masked')
    _,passive=load('passive')
    i,=[i for i,r in enumerate(actual) if r['information']['attempts']]
    assert all(x['decision']['chosenModel']==y['decision']['chosenModel'] for x,y in zip(actual[:i+1],blind))
    assert all(x['decision']['chosenModel']==y['decision']['chosenModel'] for x,y in zip(actual[:i],passive))
    _,quote=json.loads(receipts[i]['admission'])
    assert quote==actual[i]['information']['decision']
    k=quote['chosenModel']
    plan=quote['context']['stopping']
    n=min(24-i,5)
    assert plan['horizon']==n and plan['quotePolicy']=='responsive-audit.v1'
    terms=plan['creditComponents'][k]
    check(sum(terms.values())-.4,plan['buyGain'][k])
    def hits(rows,start=i,stop=i+n):
        return sum(r['verdict']['goalAchieved'] for r in rows[start:stop])
    now=hits(actual,i,i+1)-hits(passive,i,i+1)
    tail=hits(actual,i+n,24)-hits(passive,i+n,24)
    result=dict(current=10.5*now,actionFeedback=10.5*(hits(blind)-hits(passive)-now),
                label=10.5*(hits(actual)-hits(blind)))
    check(sum(result.values()),10.5*(hits(actual)-hits(passive)))
    return dict(key=case['key'],cohort=case['cohort'],admission=quote['id'],horizon=n,
                predicted=terms,realized=result,beyond=10.5*tail,
                actionDifferences=sum(x['decision']['chosenModel']!=y['decision']['chosenModel']
                                      for x,y in zip(actual,blind)),
                predictedNet=plan['buyGain'][k],realizedNet=sum(result.values())-.4)


def evaluate():
    _,cases,_=load_cases()
    paths=[compare(c) for c in cases]
    groups={}
    for name in sorted({p['cohort'] for p in paths}):
        subset=[p for p in paths if p['cohort']==name]
        def sums(field):
            return {k:sum(x[field][k] for x in subset) for k in subset[0][field]}
        groups[name]=dict(predicted=sums('predicted'),realized=sums('realized'),
            **{k:sum(x[k] for x in subset) for k in ('beyond','actionDifferences','predictedNet','realizedNet')})
    cc=[witness('cc',3,audit=a) for a in (False,True)]
    assert cc[0]['raw'][1]>cc[0]['wait'] and max(cc[1]['raw'])<cc[1]['wait']
    return dict(units='work credits relative to never purchasing. Net includes read, no hardware costs. Beyond is outside the forecast horizon.',
                diagnostic='post hoc, selected purchases only. Action differences are versus the matched masked arm.',
                witness=dict(unrestricted=cc[0],audited=cc[1]),cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    path=HERE/'quotes.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(result['cohorts'])
