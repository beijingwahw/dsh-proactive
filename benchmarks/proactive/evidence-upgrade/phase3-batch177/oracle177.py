"""Two opportunities, separated by one mandatory reference observation.
Score whole policies by separately conditioning on both observation filtrations.
Enumerate the dispatch bins literally, including cases with no extra bit.
"""
from pathlib import Path
from functools import lru_cache
from math import sqrt,fsum
import sys
BASE=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(BASE/'phase3-batch175'))
sys.path.insert(0,str(BASE/'phase3-batch172'))
from oracle175 import signal,counts,posterior
from excursion_oracle import outcome,HI,LO,GRID
from transition_oracle import update
from window_oracle import UTILITY

@lru_cache(65536)
def moments(c,first):
    post=posterior(c,False)
    target=1+first
    extra=list(c)
    extra[target]+=1
    # Integrate the latent expected rescue utility under each posterior.
    # E[p^2] is a factorial predictive moment, not the chance of one hit.
    mu=post['law'][target]
    second=mu*posterior(tuple(extra),False)['law'][target]
    rates=[b-a for a,b in zip(UTILITY[first],UTILITY[first+2],strict=True)]
    mean=fsum(v*p for v,p in zip(rates,post['law'],strict=True))
    sd=(max(rates)-min(rates))*sqrt(max(0,second-mu**2))
    return post['evidence'],mean,sd

def order(mass):
    q=list(map(fsum,zip(*mass,strict=True)))
    return int(q[1]>q[2]+1e-12)

def criterion(seq,first,direct,risk,future):
    base,now,dev=moments(counts(seq),first)
    bonus=change=contrast=0.
    if future:
        # For a fixed tape interval, condition separately on each observable
        # history. The ref-only and refined partitions have the same mass.
        for u,width in [(0,LO),(LO,HI-LO),(HI,GRID-HI)]:
            groups={}
            for z in range(4):
                coarse=outcome(z,first,u)[1]
                fine=outcome(z,first+2,u)[1]
                groups.setdefault(signal(coarse),(coarse,set()))[1].add(signal(fine))
            for blind,(s,alternatives) in groups.items():
                mass=None if direct is None else update('temporal',direct,s)
                mid=first if mass is None else order(mass)
                for v,size in [(0,HI),(HI,GRID-HI)]:
                    prev={signal(t):t for z in range(4) if (t:=outcome(z,mid,v)[1])}
                    for mask,t in prev.items():
                        final=first if mass is None else order(update('temporal',mass,t))
                        def branch(x):
                            ev,g,sd=moments(counts(seq+[x,mask]),final)
                            return ev/base,g,g-risk*sd
                        p,g,b=branch(blind)
                        factor=width*size/GRID**2
                        pieces=[branch(x) for x in sorted(alternatives)]
                        assert abs(fsum(w for w,_,_ in pieces)-p)<1e-10
                        assert abs(fsum(w*y for w,y,_ in pieces)-p*g)<1e-10
                        diff=fsum(w*max(0,a) for w,_,a in pieces)-p*max(0,b)
                        assert diff>=-1e-10
                        bonus+=factor*max(0,diff)
                        for w,y,a in pieces:
                            switch=int(a>1e-10)-int(b>1e-10)
                            change+=factor*w*abs(switch)
                            contrast+=factor*w*y*switch
    return dict(risk=risk,future=future,deviation=dev,current=now-risk*dev,bonus=bonus,
                switchProbability=change,meanContrast=contrast,total=now-risk*dev+bonus)
