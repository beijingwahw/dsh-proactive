"""A shared visible law can conceal opposite optimal inspection decisions."""
from fractions import Fraction as F
from math import prod, log
from itertools import product

def marginal(q, role):
    return q[3]+q[2-role]

def main():
    # states 00, 01, 10, 11. Same role marginals under every direct policy.
    a=[F(k,100) for k in (49,1,1,49)]
    b=[F(k,100) for k in (1,49,49,1)]
    for role in (0,1):
        assert marginal(a,role)==marginal(b,role)==F(1,2)
    grid=2**48
    gain=lambda q: F(21,2)*F(19*grid//20-grid//20,grid)*q[1]-F(2,5)
    assert gain(a)<0<gain(b)
    # Exact Bayes mixture identity under arbitrary switching forecasts.
    for bits in product([0,1],repeat=8):
        weights=[F(1,2)]*2
        forecasts=[]
        for t,y in enumerate(bits):
            scores=[F(1+(t+j*2)%4,5) for j in range(2)]
            likelihood=[p if y else 1-p for p in scores]
            forecasts.append(sum(w*p for w,p in zip(weights,likelihood))/sum(weights))
            weights=[w*p for w,p in zip(weights,likelihood)]
        assert prod(forecasts)==sum(weights)
        assert -log(prod(forecasts))+log(2*max(weights))<=log(2)+1e-12
    print('Same visible predictions, opposite net values',float(gain(a)),float(gain(b)),
          'and 256 exact mixture paths')
if __name__=='__main__':main()
