"""Re-anchor all subsequent events. Reject corrupted semantics, not stale checksums."""
from audit import read,trace,old,js,native_hash,evaluate,HERE
from copy import deepcopy
import json

def run():
    data=read('inputs')
    digest=old.sha((HERE/'inputs.json').read_bytes())
    for c in data['cases']:
        t=trace(c['key'],'adaptive')
        ix=next((i for i,w in enumerate(t['windows']) if w['result']['state']['inferred'] is False
            and w['result']['state']['testRole'] is not None and t['windows'][i+3]['result']['state']['support']),None)
        if ix is not None:break
    assert ix is not None
    validated=next(n for n in range(ix+1,ix+4) if t['windows'][n]['result']['state']['likelihood'])
    def grade(x):evaluate(c,x,'adaptive',set(),data['protocol'],digest)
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
        lambda w:state(w).update(inferred=None),
        lambda w:state(w).update(inferred=True),
        lambda w:state(w).update(testRole=None),
        lambda w:state(w)['routes'].__setitem__(1,'none'),
        lambda w:state(w)['routes'].__setitem__(3,'pass'),
        lambda w:state(w,validated).update(likelihood=None),
        lambda w:state(w,validated).update(posterior=[1,0,0,0]),
        lambda w:state(w,ix+3).update(committed=False),
        lambda w:state(w,ix+3).update(support=0),
        lambda w:state(w,ix+3)['mass'][0].reverse(),
        lambda w:alter(w,ix,lambda a:a.update(model='0'*64)),
        lambda w:alter(w,ix,lambda a:a.update(probabilities=[1,0,0])),
        lambda w:alter(w,ix,lambda a:a.update(gross=0)),
        lambda w:alter(w,validated,lambda a:a.update(weights=[0,0,0,1])),
        lambda w:alter(w,validated,lambda a:a['branches'][3].update(p=[0,0])),
        lambda w:alter(w,ix+3,lambda a:a.update(joint=[1,0,0,0])),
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
