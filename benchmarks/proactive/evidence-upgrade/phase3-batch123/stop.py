"""Bellman evaluator in units of goals. Enumerate hidden outcomes and
both post-measurement action branches. Only purchased/chosen bins update.
"""
from functools import lru_cache
from itertools import product
from margin import N, action_law, select, distribution, move, predict, interpolate

COST=.4/10.5

@lru_cache(None)
def available(i,j,h):
    if not h:return 0.
    z=(i/N,j/N)
    wait,_,_,purchase=quote(z,h)
    return max([wait]+[q-COST for q in purchase])


def future(z,h):
    x,y=[u*N for u in z]
    i,j=[min(N-1,int(u)) for u in (x,y)]
    return sum(available(i+k,j+l,h)*(1-abs(x-i-k))*(1-abs(y-j-l)) for k,l in product(range(2),repeat=2))


def quote(z,h):
    prior=action_law(select(z))
    now=sum(predict(v)*w for v,w in zip(z,prior))
    wait=base=now
    for j,q in enumerate(prior):
        for x,r in enumerate(distribution(z[j],False)):
            nxt=move(z,j,x,False)
            if h>1:
                wait+=q*r*future(nxt,h-1)
                base+=q*r*interpolate(nxt,h-1)
    immediate=[0.,0.]
    purchase=[0.,0.]
    for x,u in enumerate(distribution(z[0],False)):
        for y,v in enumerate(distribution(z[1],False)):
            bins=[x,y]
            hits=[int(x<2),int(y<2)]
            single=[move(z,j,bins[j],False) for j in range(2)]
            both=move(single[0],1,y,False)
            for read in range(2):
                action=read if hits[read] else 1-read
                for j,q in enumerate(action_law(action)):
                    immediate[read]+=q*u*v*hits[j]
                    future_value=interpolate(single[read] if read==j else both,h-1) if h>1 else 0.
                    purchase[read]+=q*u*v*(hits[j]+future_value)
    return wait,base,immediate,purchase


def plan(z,h,short):
    a=select(z)
    now=sum(predict(v)*w for v,w in zip(z,action_law(a)))
    wait,base,immediate,paid=quote(z,1 if short else h)
    gains=[10.5*(x-wait)-.4 for x in paid]
    best=a if abs(gains[0]-gains[1])<=1e-12 else int(gains[1]>gains[0])
    return dict(preferred=a,selected=best if gains[best]>1e-12 else None,now=now,immediate=immediate,
                gains=gains,wait=wait,base=base,purchase=paid)
