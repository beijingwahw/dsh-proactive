"""Rational examples fixed before implementing the history comparison."""
from fractions import Fraction as F
from itertools import product
import json

H=F(19*2**48//20,2**48)
L=F(2**48//20,2**48)
def bit(z,f):return bool(z & (2>>f))


def utility(mat,action):
    # Brute force deterministic continuation policies on all visible symbols.
    paths=[]
    f=action%2
    for z,y in product(range(4),repeat=2):
        if not mat[z][y]:continue
        for u,p in [(0,L),(L,H-L),(H,1-H)]:
            r=f^int(u>=(L if action>=2 and not bit(z,f) else H))
            symbol=(r,bit(z,r),bit(z,f) if action>=2 else None)
            now=105*bit(z,r)-22-4*int(action>=2)
            future=[105*(H*bit(y,k)+(1-H)*bit(y,1-k))-22 for k in (0,1)]
            paths.append((symbol,mat[z][y]*p,now,future))
    symbols=sorted(set(s for s,*_ in paths))
    return max(sum(p*(r+v[a[symbols.index(s)]]) for s,p,r,v in paths)
               for a in product(range(2),repeat=len(symbols)))/10


def examples():
    # Only the first role has been observed, and it failed. Last truth 0 or 1.
    # In the first world the old label determines opposite future roles.
    for targets in [(1,2),(1,1),(0,3)]:
        rows=[[F(int(k==z)) for k in range(4)] for z in (*targets,2,3)]
        # A zero previous label transitions to target 1 or 0. In order to
        # test a persistent four-state chain, use an identity kernel as well.
        yield rows
    yield [[F(int(k==z)) for k in range(4)] for z in range(4)]


def test():
    cases=[]
    for rows in examples():
        paths=[[[rows[i][j]*rows[j][k]/2 for k in range(4)] for j in range(4)] for i in (0,1)]
        total=[[x+y for x,y in zip(a,b)] for a,b in zip(*paths)]
        current=[utility(total,a) for a in range(4)]
        perfect=sum(max(utility(t,a) for a in (0,1)) for t in paths)
        cases.append(dict(rows=rows,values=current,perfect=perfect,archive=perfect-F(2,5)))
    assert cases[1]['perfect']==max(cases[1]['values'][:2])
    # Two latent chains. The previous hidden bit distinguishes them but
    # today's state is always 00, so no current probe can predict tomorrow.
    paths=[[[F(int(j==0 and k==z),2) for k in range(4)] for j in range(4)] for z in [1,2]]
    total=[[x+y for x,y in zip(a,b)] for a,b in zip(*paths)]
    values=[utility(total,a) for a in range(4)]
    perfect=sum(max(utility(t,a) for a in (0,1)) for t in paths)
    assert perfect-F(2,5)>max(values)+4
    cases.append(dict(rows=None,values=values,perfect=perfect,archive=perfect-F(2,5)))
    print(json.dumps(cases,default=float))


if __name__=='__main__':test()
