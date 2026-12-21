"""Re-anchor all subsequent events. Reject corrupted semantics, not stale checksums."""
from score import read,trace,old,js,native_hash,evaluate,HERE
from copy import deepcopy
import json

def run():
    data=read('inputs')
    digest=old.sha((HERE/'inputs.json').read_bytes())
    for c in data['cases']:
        t=trace(c['key'],'full')
        ix=next((i for i,w in enumerate(t['windows']) if w['result']['state']['inferred'] is False
            and w['result']['fact']['hit']),None)
        if ix is not None:break
    assert ix is not None
    validated=ix+1
    def grade(x):evaluate(c,x,'full',set(),data['protocol'],digest)
    def rebuilt(change):
        x=deepcopy(t)
        rows=x['windows']
        change(rows)
        prev=None
        for w in rows:
            a=json.loads(w['receipt'])
            a['previous']=prev
            w['receipt']=js(a)
            w['binding']=native_hash(w)
            r=w['result']
            r['fact']['key']=w['binding']
            prev=old.sha(js([prev,r['fact'],r['state']]).encode())
            r['anchor']=prev
        return x
    grade(t)
    grade(rebuilt(lambda w:None))
    def state(w,i=ix):return w[i]['result']['state']
    def alter(w,i,fn):
        a=json.loads(w[i]['receipt'])
        fn(a)
        w[i]['receipt']=js(a)
    def record(w):return w[ix]['saved']['records'][0]
    cases=[
        lambda w:state(w).update(last=None),
        lambda w:state(w).update(misses=1),
        lambda w:alter(w,ix,lambda a:a.update(patrol=not a['patrol'])),
        lambda w:alter(w,ix,lambda a:a.update(drought=not a['drought'])),
        lambda w:alter(w,ix,lambda a:a.update(reference=a['reference']^1)),
        lambda w:alter(w,ix,lambda a:a.update(mode='static')),
        lambda w:alter(w,ix,lambda a:a.update(last=1-a['last'])),
        lambda w:alter(w,ix,lambda a:a.update(misses=a['misses']+1)),
        lambda w:alter(w,ix,lambda a:a['oneStep'][0].update(hit=.99999)),
        lambda w:alter(w,ix,lambda a:a['oneStep'][a['action']].update(net=10)),
        lambda w:state(w).update(inferred=None),
        lambda w:state(w).update(inferred=True),
        lambda w:state(w).update(symbol=7),
        lambda w:state(w).update(spent=0),
        lambda w:state(w).update(used=False),
        lambda w:state(w).update(frozen=True),
        lambda w:state(w,validated).update(posterior=[1,0,0,0]),
        lambda w:alter(w,ix,lambda a:a.update(model='0'*64)),
        lambda w:alter(w,ix,lambda a:a.update(probabilities=[.25]*4)),
        lambda w:alter(w,ix,lambda a:a.update(probabilities=None)),
        lambda w:alter(w,ix,lambda a:a['probabilities'].__setitem__(0,1e-12)),
        lambda w:alter(w,ix,lambda a:a.update(remaining=-1)),
        lambda w:alter(w,ix,lambda a:a.update(candidates=['direct:s0'])),
        lambda w:alter(w,ix,lambda a:a.update(joint=[1,0,0,0])),
        lambda w:alter(w,ix,lambda a:a['quote'].update(net=-42)),
        lambda w:alter(w,ix,lambda a:a['quote']['options'][0]['branches'][0].update(prob=0)),
        lambda w:alter(w,ix,lambda a:a['quote']['options'][1]['branches'][0].update(next=99)),
        lambda w:alter(w,ix,lambda a:a['quote']['options'][1].update(reads=2)),
        lambda w:record(w)['information']['observation'].update(qualifies=True),
        lambda w:record(w)['information']['observation'].update(digest='0'*64),
        lambda w:record(w)['decision']['context']['actionRandomization'].update(numerator=0),
        lambda w:w[ix]['saved']['operations']['records'][0].update(state='outcome-unknown'),
        lambda w:w[ix]['result']['fact'].update(inspected=None),
        lambda w:w[ix]['artifacts'].clear(),
        lambda w:w[ix]['meter'].update(wall=999999)
    ]
    for n,change in enumerate(cases):
        x=rebuilt(change)
        try:grade(x)
        except (AssertionError,KeyError):continue
        raise AssertionError(('accepted',n))
    print('Rejected',len(cases),'re-anchored mutations, series',c['key'],'origin',ix,'validation',validated)

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    run()
