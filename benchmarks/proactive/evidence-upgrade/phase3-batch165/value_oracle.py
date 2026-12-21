"""Score each downstream action by summing over its actual dispatch intervals.
Branch over the histories of acquired bits. No TS offer is an input."""
from pathlib import Path
from functools import lru_cache
from math import fsum
import sys,json,inventory
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch164'))
from audit_oracle import base,check,sha,start,HI,LO,GRID,collection,shuffle,old,compare_task,native_hash,js
from joint_oracle import values,UTILITY
MODES=['lookahead','greedy','entropy','none','two','myopic','frozen','static','reset','shuffle']


@lru_cache(8192)
def rewards(w):
    law=base.forecast(base.cells,w)
    first=int(law[1]>law[2]+1e-12)
    v=values(law)
    assert abs(v[first]-max(v[:2]))<2e-10 and abs(v[2+first]-max(v[2:]))<2e-10
    return first,v[first],v[first+2]-v[first]


def terminal(masses):
    # Direct enumeration of which single stream obtains a probe.
    local=[rewards(w) for w in masses]
    actions=[fsum(u+v*int(j==k) for j,(_,u,v) in enumerate(local)) for k in range(len(local))]
    selection=next(k for k,v in enumerate(actions) if max(actions)-v<=1e-10)
    return 32*max(actions),selection,[q[0] for q in local]


@lru_cache(8192)
def branches(w,role,hit):
    def matching(z):return bool(z & (2>>role))==hit
    outcomes=[z for z in range(4) if matching(z)]
    negative,positive=outcomes
    x=[u*(row[positive]/(row[negative]+row[positive])) for u,row in zip(w,base.cells,strict=True)]
    p=0.
    for u in x:p+=u
    children=[tuple((a-b)/(1-p) for a,b in zip(w,x,strict=True)),tuple(a/p for a in x)]
    # Remove known likelihood and replace with a single joint observation.
    prior=[u/fsum(row[z] for z in outcomes) for u,row in zip(w,base.cells,strict=True)]
    for z,child in zip(outcomes,children,strict=True):
        raw=[u*row[z] for u,row in zip(prior,base.cells,strict=True)]
        total=fsum(raw)
        assert abs(total-(p if z==positive else 1-p))<1e-12
        assert all(abs(a/total-b)<1e-12 for a,b in zip(raw,child,strict=True))
    return p,children


def replace(masses,q,bit):
    j=q['stream']
    child=branches(masses[j],q['role'],q['hit'])[1][int(bit)]
    return masses[:j]+(child,)+masses[j+1:]


def search(masses,items,depth):
    stop=terminal(masses)[0]
    choices=[]
    types=set()
    if depth:
        for k,q in enumerate(items):
            kind=q['stream'],q['role'],q['hit']
            if kind in types:continue
            types.add(kind)
            p=branches(masses[q['stream']],*kind[1:])[0]
            vals=[]
            for bit in (False,True):
                child=replace(masses,q,bit)
                if depth==1:vals.append(terminal(child)[0])
                else:
                    leaf,offers=search(child,items[:k]+items[k+1:],depth-1)
                    vals.append(leaf+max([0]+[o['gain'] for o in offers]))
            fail,yes=vals
            gain=fsum([p*yes,(1-p)*fail,-stop,-.4])
            choices.append(dict(question=q,p=p,fail=fail,gain=gain,variance=p*(1-p),**{'pass':yes}))
    return stop,choices


def review(mode,states,items,coin,lookup):
    method=mode if mode in MODES[:5] else 'none'
    weights=[x['allocation'] for x in states]
    spec=dict(method=method,items=items,cells=base.cells,weights=weights,budget=2,horizon=32)
    masses=tuple(map(tuple,weights))
    steps=[]
    while True:
        left=2-len(steps)
        depth=0 if method=='none' else left if method=='lookahead' else min(left,1)
        stop,choices=search(masses,items,depth)
        key='variance' if method=='entropy' else 'gain'
        high=max((v[key] for v in choices),default=0)
        best=next((v for v in choices if v[key]>=high-1e-10),None)
        q=best['question'] if best and (method in ('two','entropy') or best['gain']>1e-10) else None
        s=dict(stop=stop,choices=choices,next=q,depth=depth,remaining=left,used=len(steps))
        if q is None:break
        bit=lookup(q)
        assert type(bit)==bool
        answer=dict(operation=q['operation'],revision=q['revision'],qualifies=bit)
        steps.append(dict(before=s,answer=answer))
        masses=replace(masses,q,bit)
        items=[item for item in items if item!=q]
    _,choice,first=terminal(masses)
    decision=dict(choice=choice,probabilities=[int(j==choice) for j in range(len(states))],coin=coin,first=first)
    return spec,dict(steps=steps,stop=s,decision=decision),[
        dict(s,allocation=list(w)) for s,w in zip(states,masses,strict=True)]


def plan(states,mode,i,orders,spent,coin,decision):
    n=len(states)
    reference=[s['direct'] for s in states]
    paired=[s['allocation'] for s in states]
    ordersProb=probs=alts=design=coll=None
    if i<48:
        c=collection(states,'paired',i,orders,spent,coin)
        selected,phase,quotes,coll,design,ordersProb,probs,model=[c[k] for k in
            ['selected','phase','quotes','collection','design','ordering','readProbabilities','model']]
    else:
        phase='review' if i<64 else 'future'
        orderLaw=paired if i>=64 else reference
        first=[int(q[1]>q[2]+1e-12) for w in orderLaw for q in [base.forecast(base.cells,w)]]
        quotes=[base.quote(w,f) for w,f in zip(paired,first,strict=True)]
        net=[x['net'] for x in quotes]
        alts=list(range(n))
        selected=None if i<64 else next(k for k in alts if max(net)-net[k]<=1e-10)
        if i==64:assert (selected,first)==(decision['choice'],decision['first'])
        model=sha([reference,paired])
        ordersProb=[[1-f,f] for f in first]
        probs=[int(j==selected) for j in [None,*range(n)]]
    return dict(version='adaptive-trial.v1',index=i,mode=mode,orders=orders,coin=coin,phase=phase,remaining=50-spent,
        quotes=quotes,model=model,design=design,collection=coll,alternatives=alts,decision=decision,selected=selected,
        ordering=ordersProb,readProbabilities=probs)


def learn(states,mode,i,samples,p,history,facts,protocol,streams):
    if i==32:history['base']=states
    if 32<=i<48:history.setdefault('events',[]).append(samples)
    if i<48:return base.advance(states,'myopic',i,samples)
    if i==48:history['seed']=states
    if i<64:
        history.setdefault('marginals',[]).append(samples)
        for j,f in enumerate(facts):
            rev=sha(['audit-revision.v1',protocol,streams[j],i,1-f['chosen']])
            history['items'].append(dict(revision=rev,operation=inventory.operation(protocol,rev),
                index=i,stream=j,role=f['chosen'],hit=f['hit']))
    if i>=64 and mode!='myopic':return states
    new=base.advance(states,'myopic',i,samples)
    if i==63:
        if mode=='frozen':new=history['seed']
        elif mode in ('static','reset'):new=start(len(states))
        elif mode=='shuffle':
            new=shuffle(history['base'],history['events'])
            for t,group in enumerate(history['marginals']):new=base.advance(new,'myopic',48+t,group)
    return [dict(s,allocation=v['allocation']) for s,v in zip(states,new,strict=True)]
