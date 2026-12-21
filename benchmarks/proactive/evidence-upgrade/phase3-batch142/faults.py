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
        fail('mass',lambda a,*_:a['retention'].update(probabilities=[]))
        fail('kernel',lambda a,*_:a['retention']['kernels'].__setitem__(0,'unknown'))
        fail('forecast swap',lambda a,*_:a['retention']['forecasts'].__setitem__(0,[0]*4))
        fail('order',lambda a,*_:a['retention'].update(first=1-a['retention']['first']))
        fail('choice',lambda a,*_:a['retention'].update(preferred=1-a['retention']['preferred']))
        fail('route draw',lambda a,*_:a['acquisition'].update(draw=-1))
        fail('preferred',lambda a,*_:a['acquisition'].update(preferred=2))
        fail('propensity',lambda a,*_:a['acquisition'].update(parts=[16,0,0,1]))
        fail('horizon',lambda a,*_:a['acquisition'].update(horizon=-1))
        fail('version',lambda a,*_:a['acquisition'].update(version='unknown'))
        if k in v.ACTIVE:fail('source',lambda a,b,*_:b.update(sources=[]))
        if k in v.FITTED:
            fail('tail sign',lambda a,*_:a['acquisition']['contrast'].update(tail=23))
            fail('unauthorized continuation',lambda a,*_:a['acquisition']['contrast'].update(continuation='myopic'))
            fail('features',lambda a,*_:a['acquisition']['contrast'].update(features=[]))
            fail('omit prediction',lambda a,*_:a['acquisition'].pop('contrast'))
            fail('latent context',lambda a,*_:a['acquisition']['contrast'].update(source=0))
        fail('ignore free',lambda a,*_:a['acquisition']['forecast']['none']['later'].__setitem__(0,10))
        fail('change',lambda a,*_:a['acquisition']['forecast']['options'][1].update(change=2))
        fail('omit',lambda a,*_:a.pop('acquisition'))
        fail('future score',lambda a,*_:a['acquisition']['forecast']['options'][0].update(future=40))
        fail('net',lambda a,*_:a['acquisition']['forecast']['options'][0].update(net=-80))
        fail('draw binding',lambda a,b,r,t:t['cfg']['coins'].__setitem__(0,t['cfg']['coins'][0]^1))
        fail('coin',lambda a,*_:a['retention'].update(draw=-1))
        fail('attempt',lambda a,b,r,*_:r['information'].update(attempts=2))
        fail('zero',lambda a,*_:a['probabilities'].update({a['selected']:0.}))
        fail('anonymous',lambda a,*_:a['retention'].update(shadow=[]))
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
        fail('recover',lambda a,b,r,t:t['checkpoints'][1]['retention']['states'][0].__setitem__(0,1))
        if k in v.ACTIVE:
            fail('marginal',lambda a,b,*_:b['retained'].update(predictive=0))
            fail('omit',lambda a,b,*_:b.pop('retained'))
            fail('model loss',lambda a,b,*_:b['retained'].update(likelihoods=[0]*7))
            fail('wrong posterior',lambda a,b,*_:b['retained'].update(probabilities=[]))
    print(len(rejected),'rejected')
    return rejected


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    f=loc/'faults.json'
    if sys.argv[1:]==['--record']:
        with f.open('x') as g:json.dump(out,g,indent=2)
    else:assert not sys.argv[1:] and json.loads(f.read_bytes())==out
