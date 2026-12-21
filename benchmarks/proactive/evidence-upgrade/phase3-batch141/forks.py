"""Evaluate saved pre-observation forecasts. History stays factual between
blocks. Counterfactual continuations are not appended to the native ledger."""
from pathlib import Path
from math import fsum
import json,gzip,sys
import verify as v

HERE=Path(__file__).resolve().parent


def replay(c,t):
    worlds=v.old.states(False)
    ref=v.first(t['checkpoints'][0]['anchor'])
    start=t['checkpoints'][0]['weights']
    state=v.init('acquire',start)
    data=[]
    for i in range(32,96,4):
        receipt=json.loads(t['windows'][i]['receipt'])
        a=receipt['acquisition']
        assert receipt['version']=='paired-acquisition.v1/acquire'
        assert a['horizon']==4 and a['choice']==receipt['candidates'].index(receipt['selected'])
        def branch(choice):
            model=state.copy()
            mass=start
            path=[]
            for j in range(i,i+4):
                rank=v.first(v.old.predictor(worlds,mass),ref)
                paid=choice>0 and j==i
                k=choice-1 if paid else rank
                y=[0<=x<=1000 for x in c['values'][j]]
                role=k^int(c['draws'][j][1]>=v.GRID*(v.L if paid and not y[k] else v.H))
                labels=[None,None]
                labels[role]=y[role]
                if paid:labels[k]=y[k]
                feedback,mass=v.step(worlds,model,labels)
                hit=int(y[role])
                path.append((role,hit))
                if choice==a['choice']:
                    w=t['windows'][j]
                    actual=json.loads(w['receipt'])
                    assert actual['enable']==paid and actual['ordered'][0]==v.S[k]
                    assert actual['retention']['preferred']==rank
                    assert actual['roles'][role]==json.loads(w['decision'])['chosenModel']
                    assert w['result']['labels']==labels
                    v.check(w['result']['retained'],feedback)
                    assert int(w['saved']['records'][0]['verdict']['goalAchieved'])==hit
            return path,model,mass
        paths=[branch(j) for j in range(3)]
        base=paths[0][0]
        choices=[]
        for k,x in enumerate(a['forecast']['options']):
            path=paths[k+1][0]
            direct=path[0][1]-base[0][1]
            future=sum(b[1]-p[1] for p,b in zip(base[1:],path[1:],strict=True))
            change=[j for j in range(1,4) if path[j][0]!=base[j][0]]
            assert change or future==0
            assert 0<=x['change']<=1
            v.check(x['net'],10.5*(x['direct']+x['future'])-.4)
            choices.append(dict(k=k,p=x['change'],changed=int(bool(change)),where=change,
                direct=direct,future=future,net=10.5*(direct+future)-.4,
                predictedDirect=x['direct'],predictedFuture=x['future'],predictedNet=x['net'],
                trace=path))
        data.append(dict(t=i,id=receipt['id'],choice=a['choice'],none=base,options=choices))
        _,state,start=paths[a['choice']]
    v.check(state,t['checkpoints'][-1]['retention'])
    return data


def summary(rows):
    if not rows:return None
    n=len(rows)
    def total(k):return fsum(x[k] for x in rows)
    return dict(n=n,events=int(total('changed')),expected=total('p'),
        brier=fsum((x['p']-x['changed'])**2 for x in rows)/n,zero=total('changed')/n,
        half=.25,direct=total('direct'),future=total('future'),net=total('net'),
        predictedDirect=total('predictedDirect'),predictedFuture=total('predictedFuture'),
        predictedNet=total('predictedNet'),
        positive=sum(x['future']>0 for x in rows),negative=sum(x['future']<0 for x in rows),
        errorFuture=fsum((x['predictedFuture']-x['future'])**2 for x in rows)/n,
        zeroFuture=fsum(x['future']**2 for x in rows)/n)


def run():
    d,spec=v.load()
    sources={r['key']:r['source'] for r in spec['cases']}
    series=[]
    for c in d['cases']:
        with gzip.open(HERE/'traces'/(c['key']+'-acquire.json.gz')) as src:t=json.load(src)
        assert c['key']==t['key']
        series.append(dict(key=c['key'],source=sources[c['key']],blocks=replay(c,t)))
    blocks=[b for r in series for b in r['blocks']]
    allrows=[x for b in blocks for x in b['options']]
    chosen=[b['options'][b['choice']-1] for b in blocks if b['choice']]
    overall=summary(allrows)
    assert overall['n']==len(series)*32
    passes=overall['brier']<min(overall['zero'],overall['half'])
    bins=[summary([x for x in allrows if lo<=x['p']<hi]) for lo,hi in [(0,.01),(.01,.1),(.1,.3),(.3,1.01)]]
    return dict(scope='Paired non-overlapping four-window interventions at actual acquire histories. Never sum as a new policy value.',
        all=overall,chosen=summary(chosen),bins=bins,passes=passes,series=series)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    print(out['all'],out['chosen'],out['passes'])
    p=HERE/'forks.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(p.read_bytes())==json.loads(json.dumps(out))
