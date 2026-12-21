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
        i=32+c['phase']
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
        fail('route draw',lambda a,*_:a['reserve'].update(draw=-1))
        fail('phase',lambda a,*_:a['reserve'].update(phase=-1))
        fail('remaining',lambda a,*_:a['reserve']['before'].update(remaining=8))
        fail('time left',lambda a,*_:a['reserve'].update(future=-1))
        fail('debit',lambda a,b,*_:b['debit'].update(charge=4))
        fail('budget',lambda a,b,*_:b['debit']['after'].update(remaining=-10))
        fail('state',lambda a,b,r,t:t['checkpoints'][1]['reserve'].update(remaining=7))
        if k in v.ACTIVE and k!='noRead':
            fail('source',lambda a,b,*_:b.update(sources=[]))
        if k!='noRead':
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
        i=next(j for j in range(51,61) if j%4!=c['phase'])
        fail('switch',lambda a,*_:a['reserve'].update(accept=not a['reserve']['accept']))
        fail('forecast gain',lambda a,*_:a['reserve']['offer'].update(gain=2))
        fail('forecast miss',lambda a,*_:a['reserve']['offer'].update(miss=-1))
        if k in v.LEARNED:
            for field,value in dict(id='other',bin=-1,score=9,events=-1,sources=1,reason='bad',mean=[9,9,9],source='unknown').items():
                fail('advantage '+field,lambda a,*_:a['reserve']['advantage'].update({field:value}))
        else:fail('unexpected advantage',lambda a,*_:a['reserve'].update(advantage={}))
        if k=='transfer':
            for field,value in dict(support=-1,branch=3,cents=7,id='other',source='unknown').items():
                fail('price '+field,lambda a,*_:a['reserve']['transfer'].update({field:value}))
        else:fail('unexpected profile',lambda a,*_:a['reserve'].update(transfer={}))
        fail('price of last unit',lambda a,*_:a['reserve'].update(price=10))
        fail('rewrite bank',lambda a,b,*_:b['debit']['after'].update(offers=[{}]))
        if k in v.CAPPED:
            fail('truncated',lambda a,*_:a['reserve']['before']['offers'].pop(0))
    print(len(rejected),'rejected')
    return rejected


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=run()
    f=loc/'faults.json'
    if sys.argv[1:]==['--record']:
        with f.open('x') as g:json.dump(out,g,indent=2)
    else:assert not sys.argv[1:] and json.loads(f.read_bytes())==out
