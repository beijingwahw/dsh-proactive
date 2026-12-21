"""Tamper one item at a time. No archive writes. Check both historical failures."""
import gzip,json
from copy import deepcopy
from load import load
from policy import HERE,config,policy,native

def grade():
    data,spec,digest=load()
    failures=[]
    for mode in ['full','risk','calibrated-risk']:
        if mode=='full':
            c=data['cases'][0]
            folder=HERE/'traces'
            kwargs=dict(policy=policy,protocol=data['protocol'],inputs_hash=digest)
        else:
            c=next(r for r in json.loads((native.HERE/'inputs.json').read_bytes())['cases'] if r['key']=='1d69a5514ad0a5fa')
            folder=native.HERE/('traces-risk' if mode=='risk' else 'traces-calibrated')
            kwargs={}
        with gzip.open(folder/(c['key']+'-'+mode+'.json.gz')) as f:t=json.load(f)
        cfg=native.config(c,mode,t['cfg']['series']) if mode!='full' else config(c,mode,t['cfg']['series'])
        def score(trace):return native.score(mode,c,cfg,trace,set(),**kwargs)
        expected=score(t)
        swapped=dict(t,windows=[dict(w,artifacts=dict(reversed(w['artifacts'].items()))) for w in t['windows']])
        assert score(swapped)==expected
        if mode=='calibrated-risk':
            assert expected['path'][76][:4]==[0,1,1,1]
        def reject(name,mutate,i=32):
            trace=dict(t,windows=t['windows'][:],checkpoints=deepcopy(t['checkpoints']))
            w=trace['windows'][i]=deepcopy(t['windows'][i])
            a=json.loads(w['receipt'])
            mutate(a,w,trace)
            w['receipt']=json.dumps(a)
            try:score(trace)
            except (AssertionError,KeyError):failures.append(mode+'/'+name)
            else:raise AssertionError(mode+'/'+name)
        reject('forecast',lambda a,*_:a['acquisition']['forecast']['options'][1].update(net=55.))
        reject('probability',lambda a,*_:a.update(probabilities=None))
        reject('draw',lambda a,*_:a['acquisition'].update(draw=0))
        reject('extra checkpoint',lambda a,w,t:t['checkpoints'].append({}))
        reject('feedback',lambda a,w,t:w['result'].update(labels=[None,None]))
        reject('attempt',lambda a,w,t:w['result'].update(attempts=2))
        reject('action artifact',lambda a,w,t:w['artifacts'].update({w['result']['operationId']+'.json':'{}'}))
        reject('posterior',lambda a,w,t:t['checkpoints'][0]['retention']['states'][0].__setitem__(0,1.))
        if mode=='full':
            reject('kernel advantage',lambda a,*_:a['acquisition']['stress']['values'][0].__setitem__(0,-.5))
            reject('floor',lambda a,*_:a['acquisition']['stress']['floor'].reverse())
            reject('criterion',lambda a,*_:a['acquisition']['stress'].update(criterion='mean'))
        else:
            reject('gate',lambda a,*_:a['acquisition'].update(gate='approved'),36)
            if mode=='calibrated-risk':
                reject('radius',lambda a,*_:a['acquisition']['contrast'].update(radius=0.))
    return failures

if __name__=='__main__':
    print('Rejected',len(grade()),'mutations. Artifact order invariant for all three modes.')
