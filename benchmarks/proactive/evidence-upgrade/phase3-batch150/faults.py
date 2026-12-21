"""Require semantic rejection even if a writer recomputes every anchor."""
from copy import deepcopy
import gzip,json
from confirm import HERE,read,old,js,simulate,tape,evaluate
from path import native_hash

def test():
    data=read('inputs')
    spec=read('protocol')
    for c in data['cases']:
        with gzip.open(HERE/'path-traces'/(c['key']+'-guard.json.gz')) as f:t=json.load(f)
        rows=t['windows']
        rescued=[i for i,w in enumerate(rows) if w['result']['state']['source']=='inspection' and w['result']['fact']['hit']]
        if rescued:break
    assert rescued
    ix=rescued[0]
    meta=next(s for s in spec['cases'] if s['key']==c['key'])
    original=simulate(c,'free',tape(meta,-1),True)
    def grade(x):
        evaluate(c,x,'guard',set(),data['protocol'],old.sha((HERE/'inputs.json').read_bytes()),original)
    grade(t)
    def rebuilt(change):
        x=deepcopy(t)
        change(x['windows'][ix])
        prev=None
        for w in x['windows']:
            a=json.loads(w['receipt'])
            a['previous']=prev
            w['receipt']=js(a)
            w['binding']=native_hash(w)
            r=w['result']
            r['fact']['key']=w['binding']
            prev=old.sha(js([prev,r['fact'],r['state']]).encode())
            r['anchor']=prev
        return x
    grade(rebuilt(lambda w:None))
    def change_receipt(w,fn):
        a=json.loads(w['receipt'])
        fn(a)
        w['receipt']=js(a)
    mutations=[
        lambda w:w['result']['state'].update(label=True),
        lambda w:w['result']['state'].update(source='action'),
        lambda w:w['result']['state'].update(reference=w['result']['fact']['chosen']),
        lambda w:w['result']['state']['baseline'].update(mass=[1/102]*102),
        lambda w:w['result']['state']['baseline'].update(spent=1),
        lambda w:w['result']['fact'].update(hit=False),
        lambda w:w['result']['fact'].update(inspected=None),
        lambda w:w['result']['fact'].update(inspection=w['result']['fact']['operation']),
        lambda w:change_receipt(w,lambda a:a.update(probabilities=[1,0,0])),
        lambda w:change_receipt(w,lambda a:a.update(gross=100)),
        lambda w:change_receipt(w,lambda a:a['base'].update(joint=[0,0,0,1])),
        lambda w:w['saved']['records'][0]['information']['observation'].update(qualifies=True),
        lambda w:w['saved']['operations']['records'][0].update(state='outcome-unknown'),
        lambda w:w['artifacts'].clear()
    ]
    for n,fn in enumerate(mutations):
        x=rebuilt(fn)
        try:grade(x)
        except (AssertionError,KeyError):continue
        raise AssertionError(('accepted',n))
    print('Rejected',len(mutations),'re-anchored semantic mutations at',c['key'],ix)

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    test()
