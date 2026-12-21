"""Inject independently wrong receipt components, including the actual coin law."""
from copy import deepcopy
from pathlib import Path
import importlib.util, sys, gzip, json
# Keep the historical imports isolated when running as a script.
loc=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('probe',loc/'verify.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)


def run():
    data,protocol=v.load()
    rejected=[]
    for k in protocol['arms']:
        c=data['cases'][0]
        with gzip.open(loc/'traces'/(c['key']+'-'+k+'.json.gz')) as f:t=json.load(f)
        i=32
        cfg=v.config(c,k,t['cfg']['series'])
        v.score(k,c,cfg,t,set())
        def fail(name,change):
            bad=dict(t,windows=list(t['windows']),checkpoints=deepcopy(t['checkpoints']),cfg=deepcopy(t['cfg']))
            w=bad['windows'][i]=deepcopy(t['windows'][i])
            a=json.loads(w['receipt'])
            r=w['saved']['records'][0]
            change(a,w['result'],r,bad)
            w.update(receipt=json.dumps(a),before=json.dumps([r['priorDecision'],r['information']['decision']]),
                decision=json.dumps(r['decision']))
            try:v.score(k,c,cfg,bad,set())
            except AssertionError:rejected.append(k+'/'+name)
            else:raise AssertionError(k+'/'+name)
        fail('unknown',lambda a,*_:a.update(probabilities=None))
        fail('fabricate',lambda a,*_:a.update(probabilities={'none':.2}))
        fail('law',lambda a,*_:a['challenge'].update(channel='unknown'))
        fail('region',lambda a,*_:a['challenge'].update(threshold=3))
        fail('projection',lambda a,*_:a['challenge']['tests'][1].update(boundary=[.25]*4))
        fail('model swap',lambda a,*_:a['challenge']['tests'][0].update(alternative=[0]*4))
        fail('order',lambda a,*_:a['challenge'].update(first=1-a['challenge']['first']))
        fail('permit',lambda a,*_:a['challenge'].update(authorized=True))
        if k!='noRead':
            fail('coin',lambda a,*_:a['challenge'].update(draw=a['challenge']['draw']^1))
            fail('draw binding',lambda a,b,r,t:t['cfg']['coins'].__setitem__(0,t['cfg']['coins'][0]^1))
            fail('attempt',lambda a,b,r,*_:r['information'].update(attempts=0))
        fail('zero',lambda a,*_:a['probabilities'].update({a['selected']:0.}))
        fail('anonymous',lambda a,*_:a['comparison'].update(shadow=[]))
        fail('candidate',lambda a,*_:a['candidates'].pop())
        fail('forecast',lambda a,*_:a['predictedHits'].update(none=42))
        fail('invent',lambda a,b,*_:b.update(valueEvidence=dict(contrast=.1)))
        fail('label',lambda a,b,*_:b.update(labels=[1,2]))
        fail('price',lambda a,*_:a.update(price=-.4))
        fail('formal',lambda a,b,r,*_:r['decision']['context']['actionRandomization'].update(numerator=2**48))
        fail('unbound',lambda a,b,r,*_:r['priorDecision'].update(id='other'))
        fail('oracle',lambda a,b,r,*_:r['decision']['predictions'].update(s0=13))
        fail('future',lambda a,b,r,t:a.update(previous=t['windows'][70]['result']['decisionId']))
        fail('model',lambda a,b,r,t:t['checkpoints'][2].update(logOdds=10000))
        fail('identity',lambda a,b,r,t:t['windows'][i]['saved']['config'].update(tenantId='other'))
        if k in v.ACTIVE:
            fail('logs',lambda a,*_:a['challenge'].update(logs=[1,0,0]))
            fail('capital',lambda a,*_:a['challenge'].update(capital=2))
            fail('omit',lambda a,b,*_:b.pop('test'))
            fail('sign',lambda a,b,*_:b['test'].update(factors=[0,0,0]))
            fail('recover',lambda a,b,r,t:t['checkpoints'][1].update(evidenceLogs=None))
    print(len(rejected),'rejected')
    return rejected


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    f=loc/'faults.json'
    if sys.argv[1:]==['--record']:
        with f.open('x') as g:json.dump(out,g,indent=2)
    else:assert not sys.argv[1:] and json.loads(f.read_bytes())==out
