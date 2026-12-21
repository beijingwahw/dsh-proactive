"""Post-hoc stress test. Measure state differences despite identical choices.
Recover evaluation tapes independently and only inspect budget overflows.
"""
from hashlib import shake_256
from math import fsum
from pathlib import Path
import json,gzip,sys
import verify as v

here=Path(__file__).resolve().parent
def inspect(c,draws,coins,cap):
    with gzip.open(here/'traces'/(c['key']+'-full.json.gz')) as f:
        start=json.load(f)['checkpoints'][0]
    mass=start['weights']
    state=v.init('full',mass)
    worlds=v.old.states(False)
    decisions=[]
    states=[]
    predictions=[]
    tail=[]
    for day in range(64):
        q=v.old.predictor(worlds,mass)
        predictions.append(q)
        paid=day%4==0
        j=int(coins[day//4]>=v.GRID//2) if paid else v.first(q,v.first(start['anchor']))
        y=[0<=x<=1000 for x in c['values'][32+day]]
        a=j^int(draws[day]>=v.GRID*(v.L if paid and not y[j] else v.H))
        labels=[None,None]
        labels[a]=y[a]
        if paid and j!=a:
            if draws[day]<v.H*v.GRID:
                assert not y[j]
                labels[j]=False
            else:
                tail.append(day)
                if len(tail)<=cap:labels[j]=y[j]
        decisions.append([j,a])
        _,mass=v.step(worlds,state,labels)
        states.append(mass)
    return dict(choices=decisions,posterior=states,predictions=predictions,tail=tail)

def evaluate():
    inputs=json.loads((here/'inputs.json').read_bytes())
    spec=v.inputs.spec()
    sim=json.loads((here/'sensitivity.json').read_bytes())
    rows=[]
    def tv(x,y):
        return fsum(abs(a-b) for a,b in zip(x,y,strict=True))/2
    for rep,trial in enumerate(sim['trials']):
        if not trial['compact']['over']:continue
        for c in inputs['cases']:
            key=c['key']
            meta=next(r for r in spec['cases'] if r['key']==key)
            seed=json.dumps([sim['seed'],rep,meta['source'],meta['repeat']],separators=(',',':'))
            raw=shake_256(seed.encode()).digest(80*6)
            tape=[int.from_bytes(raw[j:j+6],'big') for j in range(0,len(raw),6)]
            coins,draws=tape[:16],tape[16:]
            if sum(v.GRID*v.H<=d for d in draws[::4])<=4:continue
            full=inspect(c,draws,coins,16)
            compact=inspect(c,draws,coins,4)
            loss=full['tail'][4]
            error=[tv(a,b) for a,b in zip(full['posterior'],compact['posterior'])]
            pred=[tv(a,b) for a,b in zip(full['predictions'],compact['predictions'])]
            changed=[i for i,(a,b) in enumerate(zip(full['choices'],compact['choices'])) if a!=b]
            assert error[:loss]==[0.]*loss and pred[:loss+1]==[0.]*(loss+1)
            if not changed:assert trial['compact']['matched']>0
            rows.append(dict(rep=rep,key=key,source=meta['source'],order=meta['order'],
                tail=full['tail'],omitted=full['tail'][4:],changed=changed,posteriorTV=error,
                predictionTV=pred,maxPosteriorTV=max(error),maxPredictionTV=max(pred)))
    assert sum(len(r['omitted']) for r in rows)==sum(t['compact']['over'] for t in sim['trials'])
    assert sum(bool(r['changed']) for r in rows)==sum(len(inputs['cases'])-t['compact']['matched'] for t in sim['trials'])
    return dict(postHoc=True,rows=rows)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=evaluate()
    file=here/'overflow.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and result==json.loads(file.read_bytes())
    print([{k:v for k,v in r.items() if k not in ('posteriorTV','predictionTV')} for r in result['rows']])
