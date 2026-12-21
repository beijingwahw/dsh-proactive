"""Post hoc decomposition, separate from registered acceptance tests.
Given full historical labels, enumerate which question subsets could have
proved a strict sign. Never use these subsets to select or refit a policy.
"""
import sys,json
from itertools import combinations
from math import fsum,comb
from native179 import HERE,read,trace,check
from decision179 import build
from oracle179 import interval

def diagnose(i,g,inputs):
    dates=inputs['dates'][i]
    prefix=[trace(f'traces/{i}-{k}-random.json.gz')['days'] for k in range(4)]
    logs=[trace(f'native/{i}-{k}-never.json.gz') for k in range(4)]
    batch=read(HERE/f'audits/{i}.json')
    records={e['mode']:e['result'] for e in batch['results']}
    root=records['tree']['root']
    v,pairs,prior,probs,scope=build(i,inputs,prefix,logs,root)
    bits=(1<<len(v))-1
    data=[]
    masks=[]
    for j,(q,positive) in enumerate(pairs):
        truth=inputs['cases'][4*i]['values'][q['day']][q['site']]<=1000
        masks.append(positive if truth else bits^positive)
        p=float(probs[j])
        assert p==records['tree'].get('log',[])[0]['plan']['probabilities'][j] if records['tree']['log'] else p==records['tree']['stop']['plan']['probabilities'][j]
        data.append(dict(day=q['day'],site=q['site'],date=dates[8+q['day']],truth=truth,
                         probability=p,squared=(int(truth)-p)**2))
    counts=[]
    for k in range(min(4,len(masks))+1):
        successes=positive=negative=0
        for questions in combinations(masks,k):
            current=bits
            for mask in questions:current&=mask
            a,b=interval(v,current)
            assert a/10<=g['difference']<=b/10
            positive+=int(a>4*k)
            negative+=int(b< -4*k)
            successes+=1
        assert successes==comb(len(masks),k)
        counts.append(dict(reads=k,total=successes,positive=positive,negative=negative,
                           identified=positive+negative,rate=(positive+negative)/successes))
    assert len(v)==2**len(data)
    def days(m):return [step['result']['day'] for step in records[m]['log']]
    future=g['transfer']
    net=future['support']['net']-future['never']['net']
    logical=round(future['support']['logical']-future['never']['logical'],6)
    sign=lambda x:(x>0)-(x<0)
    selection=g['audits']['tree']['choice']
    regret=max(net,0)-(net if selection=='support' else 0)
    assert abs(regret+g['audits']['tree']['cost']-(max(future['support']['net'],future['never']['net'])-future['tree']['net']))<1e-7
    other=g['audits']['width']
    return dict(source=i,index=g['source'],historical=g['difference'],futureLogical=logical,
        futureNet=net,changedSign=sign(logical)*sign(g['difference'])<0,choice=selection,
        futureSelectionLoss=regret,futureSelectionLossWithCost=regret+g['audits']['tree']['cost'],
        questions={m:days(m) for m in records},uniform=counts,
        oneSame=days('tree')==days('one'),flatSame=days('tree')==days('flat'),
        widthFailedButPossible=not other['passed'] and any(r['identified'] for r in counts),
        forecast=data,rollingHistory=dates[40:104],futureDates=dates[104:])

def main():
    inputs=read(HERE/'inputs.json')
    report=read(HERE/'result.json')
    rows=[diagnose(i,r,inputs) for i,r in enumerate(report['rows'])]
    forecasts=[x for r in rows for x in r['forecast']]
    k=len(forecasts)
    def summarize(values):
        return dict(n=len(values),brier=fsum(x['squared'] for x in values)/len(values) if values else None,
            predicted=fsum(x['probability'] for x in values),observed=sum(x['truth'] for x in values))
    bins=[summarize([x for x in forecasts if j<=4*x['probability']<j+1]) for j in range(4)]
    assert sum(x['n'] for x in bins)==k
    stats=dict(**summarize(forecasts),bins=bins,flat=.25 if k else None,
        oneSame=sum(r['oneSame'] for r in rows),flatSame=sum(r['flatSame'] for r in rows),
        changedSign=sum(r['changedSign'] for r in rows),
        totalSelectionLoss=fsum(r['futureSelectionLoss'] for r in rows),
        withCost=fsum(r['futureSelectionLossWithCost'] for r in rows))
    result=dict(postHoc=True,stats=stats,rows=rows)
    path=HERE/'diagnosis.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(path),result)
    print(stats)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
