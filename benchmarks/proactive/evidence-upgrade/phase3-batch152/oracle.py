"""Finite prior, one inspection in two stages, two common follow-up tasks.
Independent exhaustive quadrature over possible pairs and dispatches.
"""
from math import fsum
from functools import lru_cache
from pathlib import Path
import json
HERE=Path(__file__).resolve().parent
def read(k):return json.loads((HERE/(k+'.json')).read_bytes())
GRID=2**48
HI=GRID*19//20
LO=GRID//20
H=HI/GRID
L=LO/GRID
def bit(z,r):return z//2 if r==0 else z%2
# 0..3 = joint, 4/5 = left fail/pass, 6/7 = right fail/pass
def likelihood(cell,s):
    if s<4:return cell[s]
    return fsum(p for z,p in enumerate(cell) if bit(z,(s-4)//2)==s%2)

def product(cell):
    x,y=likelihood(cell,5),likelihood(cell,7)
    return [(1-x)*(1-y),(1-x)*y,x*(1-y),x*y]

def axis(mode):
    rows=read('prior')['cells']
    return [product(c) for c in rows] if mode=='independent' else rows

def forecast(rows,mass):
    return [fsum(a*p for a,p in zip(mass,col,strict=True)) for col in zip(*rows,strict=True)]

def update(rows,mass,s):
    w=[p*likelihood(c,s) for p,c in zip(mass,rows,strict=True)]
    total=fsum(w)
    return [x/total for x in w]

def choose(xs):
    best=max(xs)
    return next(i for i,x in enumerate(xs) if x>=best-1e-10)

def dispatch(action,z,d):
    first=action%2
    cut=LO if action>=2 and not bit(z,first) else HI
    role=first^int(d>=cut)
    return role,bit(z,role),z if action>=2 and role!=first else 4+2*role+bit(z,role)

@lru_cache(None)
def events(action,z):
    # Weighted counts, including 48-bit flooring and both tails.
    return [(dispatch(action,z,x),(y-x)/GRID) for x,y in [(0,LO),(LO,HI),(HI,GRID)]]

def solve(rows,mass,steps=2,available=True,mode='adaptive'):
    assert steps in (1,2)
    # Integrate current observations without access to the next true pair.
    @lru_cache(None)
    def visit(path,steps,left):
        w=mass
        for s in path:w=update(rows,w,s)
        q=forecast(rows,w)
        if not steps:
            hits=[2*fsum(p*prob*hit for z,p in enumerate(q) for (_,hit,_),prob in events(a,z)) for a in [0,1]]
            best=choose(hits)
            return dict(action=best,options=[],hits=hits[best],reads=0.,net=10.5*hits[best]-4.4)
        actions=[0,1]+([2,3] if left else [])
        if mode=='free':actions=[0,1]
        if mode=='late' and steps==2:actions=[0,1]
        if mode=='early' and steps==1:actions=[0,1]
        options=[]
        for a in actions:
            branches={}
            now=0.
            for z,p in enumerate(q):
                for (_,hit,s),prob in events(a,z):
                    now+=p*prob*hit
                    branches[s]=branches.get(s,0.)+p*prob
            hits=now
            reads=float(a>=2)
            children=[]
            for s,p in sorted(branches.items()):
                row=visit(tuple(sorted((*path,s))),steps-1,left and a<2)
                hits+=p*row['hits']
                reads+=p*row['reads']
                children.append(dict(symbol=s,prob=p,next=row['action']))
            net=10.5*hits-2.2*(steps+2)-.4*reads
            options.append(dict(action=a,now=now,hits=hits,reads=reads,net=net,branches=children))
        chosen=options[choose([o['net'] for o in options])]
        return dict(action=chosen['action'],options=options,hits=chosen['hits'],reads=chosen['reads'],net=chosen['net'])
    return visit((),steps,available)

