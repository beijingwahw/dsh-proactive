"""Exact counterexample to restricting decisions to the two winning proposals."""
from itertools import product
from fractions import Fraction as F
GRID=1<<48

def main():
    # Each stream passes equally often on each side, with different
    # dependence. Disagreement on the winning probe, common second best.
    pair=(40,5,32)
    direct=(5,40,32)
    def outcomes(p):
        return [F(x,100) for x in (50-p,p,p,50-p)]
    def payoff(a,p):
        total=F(0)
        for z,mass in enumerate(outcomes(p)):
            b=z//2,z%2
            f=a%2
            cut=GRID//20 if a>=2 and not b[f] else 19*GRID//20
            passed=F(cut*b[f]+(GRID-cut)*b[1-f],GRID)
            total+=mass*(F(21,2)*F(passed)-F(11,5)-F(2,5)*int(a>=2))
        return total
    values={a:tuple(sum(payoff(u,p) for u,p in zip(a,model,strict=True))
        for model in (pair,direct)) for a in product(range(4),repeat=3) if sum(k>=2 for k in a)<=1}
    peak=[max(x[j] for x in values.values()) for j in range(2)]
    losses={a:tuple(x-y for x,y in zip(peak,u)) for a,u in values.items()}
    winners=[min(losses,key=lambda a:losses[a][j]) for j in range(2)]
    compromise=min(losses,key=lambda a:max(losses[a]))
    assert winners==[(2,0,0),(0,2,0)] and compromise==(0,0,2)
    # The endpoint regrets are mirror images. Equal mixing minimizes their maximum.
    mixed=max((a+b)/2 for a,b in zip(*(losses[k] for k in winners)))
    robust=max(losses[compromise])
    assert robust<mixed/2
    assert robust==F(21,2)*F((19*GRID)//20-GRID//20,GRID)*F(8,100)
    assert min(sum(v) for v in losses.values())==2*robust
    # Separate example: maximin utility and minimax regret need not agree.
    u=[(1,1),(9,0)]
    assert max(u,key=min)==(1,1)
    assert min(u,key=lambda v:max(9-v[0],1-v[1]))==(9,0)
    print('32 exact vectors. Endpoint mixture',float(mixed),'third decision',float(robust))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
