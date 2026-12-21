"""Construct an adversarial reply to EACH subsequent preference.
The choice of hidden path may depend on the proposal. The observable
transcript at any node cannot depend on an unobserved label.
"""
from game import *
import json
import sys
from verify import HERE, reserve

def root():
    m=(project(initial),)*2
    for y in (0,1,1):m=update(m,0,y)
    price=reserve(m,((1,)*3,)*2,5,True)
    assert price['gain']>max(0.,price['wait'])+1e-12
    return update(m,0,0),tuple(advance(a,k) for k,a in enumerate(m))

def counterstrategy(h,t,worlds,j):
    for force in (None,0,1):
        a=j if force is None else force
        for (flags,hit),ws in branch(worlds,counts(t),force,a).items():
            exposure=tuple((t+x,t+1) for x in flags)
            if flags!=(1,1):continue
            if h>1 and allowed(frozenset(ws),exposure,h-1):continue
            margin=min(b for _,b in ws)
            node=dict(prefer=j,selected=a,common=force,change=flags,hit=hit,worlds=len(ws),lowerMargin=margin)
            if margin<0:return node
            if h==1:continue
            children=[counterstrategy(h-1,t+1,ws,k) for k in (0,1)]
            if all(children):return dict(**node,replies=children)
    return None

def verify_tree(node,h,t,ws):
    # Verify the witness by checking every physical label pair directly.
    u=node['common']
    a=u if u is not None else node['prefer']
    assert node['selected']==a and tuple(node['change'])==(1,1)
    after=set()
    for s,b in ws:
        k=pref(s,counts(t)) if u is None else u
        for z in product((0,1),repeat=2):
            if z[a]==node['hit']:after.add((update(s,k,z[k]),b+z[a]-z[k]))
    assert node['worlds']==len(after) and node['lowerMargin']==min(b for s,b in after)
    if 'replies' not in node:
        assert node['lowerMargin']<0
        return 1
    assert h>1 and [r['prefer'] for r in node['replies']]==[0,1]
    return sum(verify_tree(child,h-1,t+1,after) for child in node['replies'])

def compute():
    b,e=root()
    assert pref(b,counts(4))==0 and pref(e,counts(4))==1
    ws=frozenset({(b,1)})
    assert allowed(ws,counts(4),4)==(0,) and allowed(ws,counts(4),3)==(0,1)
    proof=counterstrategy(4,4,ws,1)
    assert proof
    leaves=verify_tree(proof,4,4,ws)
    return dict(reference=0,proposal=1,training=[0,1,1],rescue=[0,1],leaves=leaves,proof=proof)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    p=HERE/'refutation.json'
    result=compute()
    if sys.argv[1:]==['--record']:
        with p.open('x') as f:json.dump(result,f,indent=2)
    else:
        checked=json.loads(p.read_bytes())
        assert checked==json.loads(json.dumps(result))
        verify_tree(checked['proof'],4,4,{(root()[0],1)})
    print(result['leaves'])
