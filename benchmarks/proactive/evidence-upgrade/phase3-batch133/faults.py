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
        fail('estimate',lambda a,*_:a['contrast'].update(estimate=-9.))
        fail('preferred',lambda a,*_:a['contrast'].update(preferred=2))
        fail('preweight',lambda a,*_:a['contrast'].update(weight=-1.))
        fail('prior',lambda a,*_:a['contrast'].update(frozen=5.))
        fail('algorithm',lambda a,*_:a['contrast'].update(method='unknown'))
        fail('coefficients',lambda a,*_:a['contrast'].update(coefficients={}))
        fail('clock',lambda a,*_:a['contrast']['totals'].update(count=1))
        fail('clock state',lambda a,b,r,t:t['checkpoints'][1]['contrasts'].update(count=-1))
        fail('mixture',lambda a,b,r,t:t['checkpoints'][2]['contrasts'].update(combined=-1.))
        if k in v.LEARN and k!='noRead':
            fail('missing',lambda a,b,*_:b.update(observation=None))
            fail('sample',lambda a,b,*_:b['observation'].update(sample=-6.))
            fail('loss',lambda a,b,*_:b['observation']['totals'].update(adaptive=-1.))
        if k=='guard':
            fail('stale winner',lambda a,b,*_:b.update(winner=3))
            fail('run weight',lambda a,b,r,t:t['checkpoints'][1]['orientation'][0].update(weight=-1.))
        if k not in ('noRead','adaptNone'):
            fail('coin',lambda a,*_:a['retention'].update(draw=a['retention']['draw']^1))
            fail('draw binding',lambda a,b,r,t:t['cfg']['coins'].__setitem__(0,t['cfg']['coins'][0]^1))
            fail('attempt',lambda a,b,r,*_:r['information'].update(attempts=0))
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
