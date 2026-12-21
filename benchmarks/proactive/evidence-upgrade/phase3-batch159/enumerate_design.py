"""Independent discrete quadrature. No stochastic rollouts or hidden outcomes."""
from itertools import product
from math import fsum
from collections import defaultdict
from grade import base,HI,LO,GRID

def offers(state,first):
    direct,memory=state['direct'],state['allocation']
    joint=base.forecast(base.cells,memory)
    def bid(weights,next_role):
        return base.net(base.forecast(base.cells,weights),next_role)
    groups=defaultdict(list)
    # The unpaid observation contains the dispatch bin and reference outcome.
    # Partition each such event by the additional label visible with a read.
    for z,p in enumerate(joint):
        for bin,mass in enumerate([LO,HI-LO,GRID-HI]):
            role=first^int(bin==2)
            y=base.bit(z,role)
            alternative=(bin==1 and y==0) or bin==2
            groups[bin,role,y].append((z,p*mass/GRID,alternative))
    branches=[]
    for (_,role,y),entries in groups.items():
        event=4+2*role+y
        q=base.forecast(base.cells,base.update(base.cells,direct,event))
        next_role=int(q[1]>q[2]+1e-12)
        free=bid(base.update(base.cells,memory,event),next_role)
        paid=[(mass,bid(base.update(base.cells,memory,z),next_role)) for z,mass,reveals in entries if reveals]
        branches.append((free,fsum(x[1] for x in entries),paid))
    assert abs(fsum(t[1] for t in branches)-1)<1e-12
    return branches,bid(memory,first)

def compute(states,first,exhaustive=False):
    arms=[offers(x,y) for x,y in zip(states,first,strict=True)]
    options=[]
    for j,(own,now) in enumerate(arms):
        others=[arm for i,arm in enumerate(arms) if j!=i]
        fixed=max([0.]+[net for _,net in others])
        rivals={0.:1.}
        for events,_ in others:
            updated=defaultdict(float)
            for old,p in rivals.items():
                for amount,u,_ in events:updated[max(old,amount)]+=u*p
            rivals=updated
        def change(best):
            return fsum(p*(max(best,bid)-max(best,base_bid)) for base_bid,_,outcomes in own for p,bid in outcomes)
        value=fsum(w*change(x) for x,w in rivals.items())
        assert value>=-1e-10
        if exhaustive:
            from math import prod
            assert len(states)<=5
            brute=fsum(prod(x[1] for x in row)*change(max([0.]+[x[0] for x in row]))
                       for row in product(*(events for events,_ in others)))
            assert abs(brute-value)<1e-10
        options.append(dict(moving=max(0.,value),fixed=max(0.,change(fixed)),now=now,
                            disclosure=fsum(p for _,_,outcomes in own for p,_ in outcomes)))
    return options

def sampler(xs,start,coin):
    n=len(xs)
    greedy=next(j for j in [(i+start)%n for i in range(n)] if max(xs)-xs[j]<=1e-10)
    quarter=GRID//4
    selected=greedy if coin>=quarter else ((coin+1)*n-1)//quarter
    law=[0]+[((j+1)*quarter//n-j*quarter//n+3*quarter*(j==greedy))/GRID for j in range(n)]
    return greedy,selected,law
