"""Fixed exogenous paired files only. Never an estimator for remote actions."""
from pathlib import Path
from math import fsum, log
import json, gzip, sys, importlib.util

root=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('independent',root/'verify.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
worlds=v.old.states(False)


def roll(state,ref,truth,draws,role):
    # Exact integration of all 16 paths under the *fixed* labels.
    # Also propagate the unique path selected by the original draws.
    def node(state,t,j,on_path):
        y=truth[t]
        keep=v.L if t==0 and not y[j] else v.H
        actual=j if draws[t]<keep*v.GRID else 1-j
        path=[]
        mean=[0.]*(4-t)
        for k,weight in ((j,keep),(1-j,1-keep)):
            live=on_path and k==actual
            future=[]
            avg=[]
            if t<3:
                labels=[b if l==k or (not t and l==j) else None for l,b in enumerate(y)]
                child=state.copy()  # step replaces the lists
                _,mass=v.step(worlds,child,labels)
                rank=v.first(v.old.predictor(worlds,mass),ref)
                future,avg=node(child,t+1,rank,live)
            if live:path=[[j,k,int(y[k])]]+future
            for i,x in enumerate([int(y[k])]+avg):mean[i]+=weight*x
        return path,mean
    path,mean=node(state,0,role,True)
    assert len(path)==4
    return dict(path=path,mean=mean,hits=sum(row[2] for row in path),integrated=fsum(mean))


def classify(x):
    return 0 if abs(x)<=1e-10 else (1 if x>0 else -1)


def block(c,idx,windows,state,identity):
    group=windows[idx:idx+4]
    receipt=json.loads(group[0]['receipt'])
    assert receipt['enable'] and all(not json.loads(w['receipt'])['enable'] for w in group[1:])
    y=[[0<=x<=1000 for x in z] for z in c['values'][idx:idx+4]]
    draws=[x[1] for x in c['draws'][idx:idx+4]]
    ref=receipt['retention']['reference']
    plan=receipt['continuation']
    scores=plan['scores']
    v.check(scores,v.risks(state,ref))
    p=v.project(state)
    z=sum((2*b[0]+b[1])*4**(3-i) for i,b in enumerate(y))
    forecast={k:scores[0][k]-scores[1][k] for k in ('total','one','open')}
    arms=[roll(state,ref,y,draws,j) for j in range(2)]
    actual=arms[plan['first']]['path']
    for w,(j,k,hit) in zip(group,actual,strict=True):
        assert json.loads(w['receipt'])['ordered'][0]==v.S[j]
        assert json.loads(w['decision'])['chosenModel']==v.S[k]
        assert w['saved']['records'][0]['verdict']['goalAchieved']==bool(hit)
    # "one" is a two-window forecast. Compare it to two windows for
    # forecast error and to four for routing regret, never interchange them.
    delta=[x-y for x,y in zip(arms[0]['mean'],arms[1]['mean'])]
    exact=fsum(delta)
    realized=arms[0]['hits']-arms[1]['hits']
    policy={k:.5+.375*classify(d) for k,d in forecast.items()}
    policy.update(fair=.5,strong=.875 if not plan['preferred'] else .125)
    policy['weak']=1-policy['strong']
    policy['reverse']=1-policy['total']
    assert policy['total']==plan['probability']
    coin=plan['draw']/v.GRID
    return dict(**identity,start=idx,first=plan['first'],coin=coin,policy=policy,scores=scores,arms=arms,
        prediction=forecast,realized=realized,exact=exact,exactByLag=delta,
        wordLogLoss=-log(p[z]),wordBrier=1-2*p[z]+fsum(x*x for x in p),
        forecastError={k:d-(fsum(delta[:2]) if k=='one' else exact) for k,d in forecast.items()},
        advantages={k:dict(integrated=(policy['total']-r)*exact,
            original=(int(coin<policy['total'])-int(coin<r))*realized) for k,r in policy.items()})


def report(rows):
    n=len(rows)
    def mean(f):return fsum(f(b) for b in rows)/n
    def sign(b,key):return classify(b['prediction'][key])
    def errors(key):
        return dict(ties=sum(sign(b,key)==0 for b in rows),
            switches=sum(sign(b,key)!=sign(b,'total') for b in rows),
            reversals=sum(sign(b,key)*sign(b,'total')<0 for b in rows),
            changedDraw=sum((b['coin']<b['policy'][key])!=bool(1-b['first']) for b in rows),
            meanAbsGap=mean(lambda b:abs(b['prediction'][key])),
            gapBias=mean(lambda b:b['forecastError'][key]),gapMse=mean(lambda b:b['forecastError'][key]**2),
            meanError=mean(lambda b:fsum(s[key]-fsum(t['mean'][:2 if key=='one' else 4]) for s,t in zip(b['scores'],b['arms']))/2),
            mse=mean(lambda b:fsum((s[key]-fsum(t['mean'][:2 if key=='one' else 4]))**2 for s,t in zip(b['scores'],b['arms']))/2))
    return dict(n=n,forecast={k:errors(k) for k in rows[0]['prediction']},
        wordLogLoss=mean(lambda b:b['wordLogLoss']),wordBrier=mean(lambda b:b['wordBrier']),
        meanAbsEffect=mean(lambda b:abs(b['exact'])),exactTies=sum(classify(b['exact'])==0 for b in rows),
        correct=sum(sign(b,'total')*classify(b['exact'])>0 for b in rows),
        wrong=sum(sign(b,'total')*classify(b['exact'])<0 for b in rows),
        predictedVsFair=fsum((b['policy']['total']-.5)*b['prediction']['total'] for b in rows),
        attainableVsFair=fsum(.375*abs(b['exact']) for b in rows),
        advantage={k:{f:fsum(b['advantages'][k][f] for b in rows) for f in ('integrated','original')}
            for k in rows[0]['policy']})


def run():
    data,protocol=v.load()
    cases={c['key']:c for c in protocol['cases']}
    rows=[]
    for c in data['cases']:
        identity={k:cases[c['key']][k] for k in ('source','order','repeat','key')}
        with gzip.open(root/'traces'/(c['key']+'-tree.json.gz')) as f:t=json.load(f)
        state=t['checkpoints'][0]['retention'].copy()
        for i in range(32,96,4):
            rows.append(block(c,i,t['windows'],state,identity))
            for w in t['windows'][i:i+4]:
                ack,_=v.step(worlds,state,w['result']['labels'])
                v.check(ack,w['result']['retained'])
        v.check(state,t['checkpoints'][-1]['retention'])
    return dict(pooled=report(rows),sources={str(j):report([x for x in rows if x['source']==j]) for j in data['eligible']},
        scope='local four-window replacements on tree histories, original draw or integrated. No cross-block policy claim.',rows=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    print(out['pooled'])
    file=root/'compare.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        v.check(json.loads(file.read_bytes()),out)
