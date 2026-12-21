"""Re-seal all subsequent IDs and audit anchors after semantic tampering."""
from grade import read,trace,evaluate,js,sha,old,native_hash,HERE
prior=read("prior")
import json
from copy import deepcopy

def rebuild(t):
    head=sha(['inspection-experiment.v1',t['cfg'],prior])
    prev=None
    count=0
    def push(e):
        nonlocal count,head
        count+=1
        head=sha([head,count,js(e)])
    for day in t['days']:
        a=json.loads(day['admission'])
        a['previous']=prev
        a['key']=sha([t['cfg'],a['plan'],prev])
        for task in a['tasks']:task['key']=a['key']
        day['admission']=js(a)
        push(dict(kind='plan',batch=a))
        for j,w in enumerate(day['windows']):
            w['receipt']=js(a['tasks'][j])
            w['binding']=w['fact']['key']=native_hash(w)
            push(dict(kind='bind',j=j,key=w['binding']))
            push(dict(kind='fact',j=j,fact=w['fact']))
        push(dict(kind='commit',state=day['state']))
        prev=sha([a['key'],[w['fact'] for w in day['windows']],day['state']])
        day['status'].update(head=head)
    return t

def run():
    assert __debug__
    data=read('inputs')
    t=trace(0,'randomized')
    digest=old.sha((HERE/'inputs.json').read_bytes())
    def grade(x):return evaluate(x,'randomized',0,data,read('protocol'),digest,set())
    assert grade(t)==grade(rebuild(deepcopy(t)))
    day,j=next((i,j) for i,d in enumerate(t['days']) for j,e in enumerate(d['state']['samples']) if e['disclosed'] is True and json.loads(d['admission'])['plan']['lottery'])
    def alter(fn):
        def change(d):
            a=json.loads(d['admission'])
            fn(a,a['plan'])
            d['admission']=js(a)
        return change
    def fact(d):return d['windows'][j]['fact']
    def state(d):return d['state']
    def saved(d):return d['windows'][j]['saved']
    def record(d):return saved(d)['records'][0]
    cases=[
        alter(lambda a,p:p.update(selected=None)),
        alter(lambda a,p:p.update(orders=[1]*len(a['tasks']))),
        alter(lambda a,p:p.update(probabilities=None)),
        alter(lambda a,p:p.update(probabilities=[1/len(p['probabilities'])]*len(p['probabilities']))),
        alter(lambda a,p:p['probabilities'].__setitem__(0,1e-14)),
        alter(lambda a,p:p.update(coin=(p["coin"]+2**47)%2**48)),
        alter(lambda a,p:p.update(remaining=64)),
        alter(lambda a,p:p.update(model='d'*64)),
        alter(lambda a,p:p['quotes'][j].update(conditional=.9999)),
        alter(lambda a,p:p['quotes'][j].update(afterMiss=0)),
        alter(lambda a,p:p['quotes'][j].update(redirect=1)),
        alter(lambda a,p:p.update(retain=p['mask'])),
        alter(lambda a,p:p['reference'][j].update(net=-1)),
        alter(lambda a,p:p['direct'].__setitem__(j,[1,0,0,0])),
        alter(lambda a,p:a['tasks'][j].update(tenantId='foreign')),
        alter(lambda a,p:a['tasks'][(j+1)%len(a['tasks'])].update(enable=True)),
        lambda d:fact(d).update(hit=False),
        lambda d:fact(d).update(draw=0),
        lambda d:fact(d).update(attempt=fact(d)['probeAttempt']),
        lambda d:fact(d).update(probeAttempt=None),
        alter(lambda a,p:p.update(phase='collect')),
        alter(lambda a,p:p.update(lottery=False)),
        lambda d:state(d)['samples'][j].update(hit=True),
        lambda d:state(d)['samples'][j].update(disclosed=None),
        lambda d:state(d).update(directWeights=state(d)['weights']),
        lambda d:state(d).update(reads=0),
        lambda d:state(d).update(weights='0'*64),
        lambda d:record(d)['information']['observation'].update(qualifies=True),
        lambda d:record(d)['information']['observation'].update(digest='0'*64),
        lambda d:record(d)['verdict'].update(goalAchieved=False),
        lambda d:saved(d)['operations']['records'][0].update(state='outcome-unknown'),
        lambda d:d['windows'][j]['artifacts'].clear(),
        lambda d:d['windows'][j]['meter'].update(user=-1)
    ]
    # Only mutate the suffix. No alteration is accepted merely because
    # replay can reproduce an anchor calculated from the same bad labels.
    for k,change in enumerate(cases):
        x=deepcopy(t)
        change(x['days'][day])
        rebuild(x)
        try:grade(x)
        except (AssertionError,KeyError):continue
        raise AssertionError(('accepted corruption',k))
    print('Rejected',len(cases),'re-anchored semantic mutations on day',day)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    run()
