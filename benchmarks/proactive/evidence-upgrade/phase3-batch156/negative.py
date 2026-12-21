"""Attack the semantic score after changing the recorded decision or label."""
from copy import deepcopy
from audit import check,labels
from links import read

def test():
    job=read('jobs')[0]
    traces={r['trace']['method']:r['trace'] for r in read('measurements')[:5]}
    methods=list(traces)
    truth=labels()
    assert check(job,truth,methods,traces)['minimum']==6
    tries=0
    def fail(v,p,t):
        nonlocal tries
        try:check(v,p,methods,t)
        except AssertionError:tries+=1
        else:raise AssertionError('accepted invalid review')
    for mutation in (
        lambda x:x['transcript'][0].update(upper=0),
        lambda x:x['transcript'][-1].update(reason='positive'),
        lambda x:x['transcript'][0].update(next=x['transcript'][1]['next']),
        lambda x:x['transcript'][0]['expected'].update(numerator='0'),
        lambda x:x['opened'][0].update(bytes=0),
        lambda x:x['opened'].__setitem__(0,x['opened'][1]),
        lambda x:x['transcript'][-1].update(used=5)
    ):
        changed=deepcopy(traces)
        mutation(changed['forecast'])
        fail(job,truth,changed)
    altered=deepcopy(traces)
    trace=altered['forecast']
    trace['opened'].pop()
    trace['transcript'].pop()
    trace['transcript'][-1].update(reason='inconclusive',next=None,expected=None)
    fail(job,truth,altered)
    tampered=deepcopy(job)
    action=traces['forecast']['transcript'][0]['next']
    q=next(v for v in tampered['input']['forecasts'] if v['revision']==action['revision'])
    q['numerator']=1024-q['numerator']
    fail(tampered,truth,traces)
    altered=dict(truth)
    r,hit=altered[action['operation']]
    altered[action['operation']]=(r,not hit)
    fail(job,altered,traces)
    print('Rejected',tries,'independent score, stop, cost, forecast and receipt mutations.')

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    test()
