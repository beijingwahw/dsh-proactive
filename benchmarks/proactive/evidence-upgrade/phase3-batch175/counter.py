"""Synthetic finite oracles. The observation is a subset of possible states."""
from fractions import Fraction as F
from itertools import combinations,product
from math import comb
import json

def cases():
    H=F(19*2**48//20,2**48)
    L=F(2**48//20,2**48)
    price=F(2,5)
    boundary=price/(F(21,2)*(H-L))
    assert F(1,32)<boundary<F(1,21)
    # Histories with identical observed marginals can have opposite read decisions.
    # Order of states 00,01,10,11. Single observations do not reveal association.
    a=[F(1,2),0,0,F(1,2)]
    b=[0,F(1,2),F(1,2),0]
    def likelihood(q,seq):
        v=1
        for mask in seq:v*=sum(q[z] for z in range(4) if mask>>z&1)
        return v
    assert likelihood(a,[3,12,5,10])==likelihood(b,[3,12,5,10])
    assert min(a[1:3])<boundary<min(b[1:3])
    def oracle(seq,smooth):
        total=F(0)
        forecasts=[F(0)]*4
        weights=[F(0)]*16
        for size in ([4] if smooth else range(1,5)):
            for support in combinations(range(4),size):
                k=sum(1<<z for z in support)
                for path in product(*[[z for z in support if mask>>z&1] for mask in seq]):
                    p=F(1) if smooth else F(1,4*comb(4,size))
                    prior=[int(z in support) for z in range(4)]
                    for i,z in enumerate(path):
                        p*=F(prior[z],size+2*i)
                        prior[z]+=2
                    total+=p
                    weights[k]+=p
                    for z in range(4):forecasts[z]+=p*F(prior[z],size+2*len(seq))
        return dict(law=[x/total for x in forecasts],support=[x/total for x in weights],evidence=total)
    pairs=[[],[3],[3,12,5,10],[1,8]*6,[1,8]*6+[2],[6^5,8,5,3,12,10,1,4],[1,2,4,8]]
    for seq in pairs:
        for smooth in (False,True):
            yield dict(seq=seq,smooth=smooth,**oracle(seq,smooth))
    assert oracle([1,8]*6,False)['law'][1]<boundary
    assert oracle([2,4]*6,False)['law'][1]>boundary
    # One observation outside the favored face eliminates it completely.
    assert oracle([1,8]*6+[2],False)['support'][9]==0


if __name__=='__main__':print(json.dumps(list(cases()),default=float))
