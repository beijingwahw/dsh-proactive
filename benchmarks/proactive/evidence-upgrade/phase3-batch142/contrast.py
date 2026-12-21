"""Independent, paired exogenous-file interventions from horizon prefixes.
Only the evaluator sees both outcomes. Never feed a future outcome to a policy.
"""
from math import fsum
from pathlib import Path
import json,gzip,sys
import verify as v
branch,contrast,worlds=v.fit.branch,v.fit.contrast,v.fit.worlds

HERE=Path(__file__).resolve().parent


def audit(c,meta):
    with gzip.open(HERE/'traces'/(c['key']+'-horizon.json.gz')) as f:t=json.load(f)
    start=t['checkpoints'][0]
    ref=v.first(start['anchor'])
    state,w=start['retention'],start['weights']
    for i in range(32,96,16):
        group=t['windows'][i:i+16]
        a=json.loads(group[0]['receipt'])
        root=a['acquisition']
        check=v.check
        check(a['joint'],v.old.predictor(worlds,w))
        check(root,v.acquisition('horizon',state,v.first(a['joint'],ref),ref,c['coins'][(i-32)//4],i-32))
        # Use the forecast stored before the native action, including its own rounding.
        forecast=root['contrast']
        j=root['choice']
        ranks=[None,0,1]
        labels=[[0<=x<=1000 for x in row] for row in c['values'][i:i+16]]
        tape=[u for _,u in c['draws'][i:i+16]]
        coins=c['coins'][(i-32)//4:(i-32)//4+4]
        paths=[]
        pay=[]
        for k in ranks:
            path,p=branch(state,w,ref,k,labels,tape,coins)
            paths.append(path)
            pay.append(p)
        # Check the actual path against the forced branch before advancing the prefix.
        for row,window in zip(paths[j],group,strict=True):
            decision=json.loads(window['decision'])
            admission=json.loads(window['receipt'])
            reward=window['saved']['records'][0]['verdict']['goalAchieved']
            assert row==[v.S.index(admission['ordered'][0]),int(admission['enable']),
                         v.S.index(decision['chosenModel']),int(reward)]
            update,w=v.step(worlds,state,window['result']['labels'])
            check(update,window['result']['retained'])
        near,tail=contrast(pay[1],pay[2])
        def utility(p):return round(fsum(10.5*hit-2.2-.4*read for _,read,_,hit in p),1)
        yield dict(key=c['key'],source=meta['source'],t=i,decision=a['id'],chosen=j,
            forecast={k:forecast[k] for k in ['near','tail','total']},
            truth=dict(near=near,tail=tail,total=near+tail),
            netByForcedChoice=list(map(utility,paths)),paths=paths,
            eligible=all(x['net']>1e-10 for x in root['forecast']['options']),
            impact=four_gap(root))


def four_gap(a):
    x,y=a['forecast']['options']
    return x['change']-y['change']


def summary(rows):
    def mse(p,t):return fsum((r['truth'][t]-(r['forecast'][p] if p else 0.))**2 for r in rows)/len(rows)
    def sign(x):return int(x>1e-10)-int(x< -1e-10)
    def ranking(k):
        active=[r for r in rows if r['eligible']]
        def pred(r):return sign(r['impact'] if k=='impact' else r['forecast'][k])
        d=[pred(r)*r['truth']['total'] for r in active]
        return dict(correct=sum(x>1e-10 for x in d),wrong=sum(x< -1e-10 for x in d),
            indifferent=sum(abs(x)<=1e-10 for x in d),expectedUnpaidAboveSplit=13/32*fsum(d))
    def score(k):
        return dict(mse=mse(k,k),zero=mse(None,k),
            different=sum(abs(r['truth'][k])>1e-10 for r in rows))
    return dict(count=len(rows),eligible=sum(r['eligible'] for r in rows),
        near=score('near'),tail=score('tail'),total=score('total'),shortMse=mse('near','total'),
        ranking={k:ranking(k) for k in ('impact','near','total')},
        delayedOnly=sum(abs(r['truth']['near'])<=1e-10 and abs(r['truth']['tail'])>1e-10 for r in rows))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    data,spec=v.load()
    meta={r['key']:r for r in spec['cases']}
    rows=[r for c in data['cases'] for r in audit(c,meta[c['key']])]
    assert len(rows)==len(set(r['decision'] for r in rows))==len(data['cases'])*4
    sources={str(s):summary([r for r in rows if r['source']==s]) for s in data['eligible']}
    allrows=summary(rows)
    print(allrows)
    passed=allrows['tail']['mse']<allrows['tail']['zero'] and allrows['total']['mse']<allrows['shortMse']
    result=dict(overall=allrows,sources=sources,passes=passed,rows=rows)
    output=HERE/'contrast.json'
    if sys.argv[1:]==['--record']:
        with output.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        v.check(json.loads(output.read_bytes()),result)
