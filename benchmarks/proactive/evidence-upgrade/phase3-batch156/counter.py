"""Stand-alone counterexamples. Integer units of half-steps are not needed."""
from itertools import product, permutations
from fractions import Fraction as Q

def classify(lo,hi):
    return 'positive' if lo>0 else 'negative' if hi<0 else 'equal' if lo==hi==0 else 'inconclusive'

def test():
    # Base interval [−1,1] plus a possible 1. Its numeric width can shrink,
    # but revealing that evidence cannot change the sign decision.
    assert {classify(-1+x,1+x) for x in (0,1)}=={'inconclusive'}
    # Two opposing terms on the same version provably cancel.
    assert [(1-2*x)+(2*x-1) for x in (0,1)]==[0,0]
    # Decide whether an unknown weighted sum is strictly positive.
    # Maximal width reduction can cost strictly more reads.
    w=[2,1,1]
    p=[Q(1,16),Q(15,16),Q(15,16)]
    def expected(order):
        e=0
        for bits in product((0,1),repeat=3):
            mass=1
            for x,q in zip(bits,p):mass*=q if x else 1-q
            for j,i in enumerate(order,1):
                if bits[i]*w[i]>0:break
            e+=j*mass
        return e
    width=expected((0,1,2))
    best=min(expected(order) for order in permutations(range(3)))
    assert (width,best)==(Q(511,256),Q(273,256))
    assert width>best
    # Zero is a separate answer and cannot be rounded to a success.
    assert [classify(x,x) for x in (-1,0,1)]==['negative','equal','positive']
    print('Expected reads for width and optimal order',width,best)

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    test()
