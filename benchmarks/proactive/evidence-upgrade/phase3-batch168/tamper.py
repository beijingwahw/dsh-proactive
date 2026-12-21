"""Reject changed policy inputs and releases without consulting bindings."""
from grade_factorial import read,trace,evaluate,HERE,hashlib
from factorial_oracle import *
from records import verify_operations
from copy import deepcopy

def main():
    data=read('inputs')
    inventory0=read('inventory')
    cfg=read('protocol')
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    rejected=0
    def reject(fn):
        nonlocal rejected
        try:fn()
        except AssertionError:
            rejected+=1
            return
        raise AssertionError('accepted corruption')
    t=trace(0,'reconcile')
    # Early corruption must fail when reconstructing the proposal or observation.
    for i,field,change in [(64,'request',dict(limit=114)),(64,'request',dict(use=dict(release=False,update=True))),(64,'request',dict(probabilities=[0])),
                           (64,'request',dict(start=105)),(64,'request',dict(index=63)),
                           (64,'state',dict(bound=dict(floor=105,delta=105,unresolved=[])))]:
        day=t['days'][i]
        before=day[field]
        day[field]=dict(before,**change)
        reject(lambda:evaluate(t,'reconcile',0,data,cfg,digest,set(),inventory0))
        day[field]=before
    for m in ONLINE:
        for k in range(4):
            t=trace(k,m)
            if not t['archive']['opened']:continue
            answers=[x['witness'] for x in t['days'] if x['witness']]
            verify_operations(t['archive'],answers,inventory0,set())
            def corrupt(fn):
                a=deepcopy(t['archive'])
                fn(a)
                reject(lambda:verify_operations(a,answers,inventory0,set()))
            corrupt(lambda x:x['operations']['records'][0]['identity'].update(tenantId='wrong'))
            corrupt(lambda x:x['operations']['records'][0]['attempts'][0].update(state='outcome-unknown'))
            corrupt(lambda x:x['operations']['records'][0]['attempts'][0].update(evidence='0'*64))
            corrupt(lambda x:x['opened'][0].update(bytes=0))
            wrong=deepcopy(answers)
            wrong[0]['qualifies']=not wrong[0]['qualifies']
            reject(lambda:verify_operations(t['archive'],wrong,inventory0,set()))
            print('Rejected',rejected,'changes including native archive receipts.')
            return
    print('Rejected',rejected,'changes. No daily archive disclosure in these inputs.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
