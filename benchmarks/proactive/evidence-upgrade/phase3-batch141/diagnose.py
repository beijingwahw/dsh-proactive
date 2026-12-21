"""Post-hoc. Diagnose whether predicting a change is easier than ranking
the two inspections by the causal hit contrast. Never fit on the answers."""
from statistics import median
from math import fsum
import json,sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
def load(name):return json.loads((HERE/(name+'.json')).read_bytes())


def run():
    s=load('support')
    requests={x['context']['id']:x for x in s['events']}
    forks=load('forks')
    integrated=load('integrated')
    pairs=[]
    bins=[]
    for fact,law in zip(forks['series'],integrated['series'],strict=True):
        assert fact['key']==law['key']
        for r,q in zip(fact['blocks'],law['blocks'],strict=True):
            assert r['id']==q['id'] and r['t']==q['t']
            e=requests.pop(r['id'])
            a=e['context']['acquisition']
            assert e['chosen']==r['choice']==a['choice']
            pred=a['forecast']['options']
            close=lambda x,y:abs(x-y)<1e-10
            for f,p,z in zip(pred,r['options'],q['options'],strict=True):
                assert close(f['change'],p['p']) and close(f['future'],p['predictedFuture'])
                assert close(z['net'],10.5*(z['direct']+z['future'])-.4)
            assert close(*[o['direct'] for o in pred])
            assert close(*[o['direct'] for o in q['options']])
            assert e['targets']['impact'][0]==e['targets']['acquire'][0]==e['targets']['myopic'][0]
            delta=lambda rows,k:rows[0][k]-rows[1][k]
            vals=[(p['p'],p['changed']) for p in r['options']]
            bins.extend(vals)
            pairs.append(dict(key=fact['key'],source=fact['source'],t=r['t'],
                eligible=e['probabilities'][0]<.5,
                acquisition=delta(pred,'future'),impact=delta(pred,'change'),
                actual=delta(q['options'],'future'),change=delta(q['options'],'change'),
                realized=delta(r['options'],'future')))
    assert not requests and len(pairs)==256
    def compare(subset,score,target):
        d=[(x[score],x[target]) for x in subset]
        relevant=[(x,y) for x,y in d if abs(y)>1e-10]
        stats=dict(n=len(d),nonzero=len(relevant),correct=sum(x*y>0 for x,y in relevant),
            wrong=sum(x*y<0 for x,y in relevant),medianGap=median(abs(x) for x,y in d),
            aboveFair=fsum((y if x>0 else -y if x<0 else 0)/2 for x,y in relevant))
        if (score,target) in [('acquisition','actual'),('impact','change')]:
            stats.update(meanSquaredError=fsum((x-y)**2 for x,y in d)/len(d),
                         zeroError=fsum(y*y for x,y in d)/len(d))
        return stats
    def comparisons(group):
        return dict(value=compare(group,'acquisition','actual'),change=compare(group,'impact','change'),
            byImpact=compare(group,'impact','actual'))
    result=comparisons(pairs)
    forecast=forks['all']
    mean=fsum(y for _,y in bins)/len(bins)
    constant=mean*(1-mean)
    assert abs(fsum((x-y)**2 for x,y in bins)/len(bins)-forecast['brier'])<1e-12
    sources={str(k):comparisons([p for p in pairs if p['source']==k]) for k in sorted({p['source'] for p in pairs})}
    return dict(scope='Post-hoc local ranking on acquire histories, integrated future hit gains at fixed revisions. No promotion.',
        empiricalConstantBrier=constant,overall=result,eligible=comparisons([x for x in pairs if x['eligible']]),
        sources=sources,pairs=pairs)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    print(out['overall'])
    p=HERE/'diagnosis.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(p.read_bytes())==out
