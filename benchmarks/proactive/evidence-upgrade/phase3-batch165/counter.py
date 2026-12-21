"""Exact complementarity and a double-counting trap. No simulated trials."""
from fractions import Fraction as F
from math import prod
from itertools import product

def risk():
    grid=1<<48
    scale=32*F(21,2)*F(grid*19//20-grid//20,grid)
    # Both roles have marginal .5. Inspection benefit differs by regime.
    q=[F(34,100),F(6,100)]
    rival=F(32,100)
    def chance(bits):
        return [F(1,2)*prod(2*x if y else 1-2*x for y in bits) for x in q]
    def expected(bits):
        z=chance(bits)
        return sum(x*w for x,w in zip(q,z))/sum(z)
    assert max(expected([b]) for b in [0,1])<rival<expected([1,1])
    gain=sum(sum(chance(bits))*scale*max(0,expected(bits)-rival) for bits in product((0,1),repeat=2))
    cost=F(2,5)*(1+sum(chance([1])))
    assert gain>cost
    print('One read net',float(-F(2,5)),'two-step net',float(gain-cost))
    # Conditional likelihood: observing role 0 fail then role 1 pass must
    # have exactly the likelihood of joint state 01.
    rows=[[F(1,10),F(1,5),F(1,5),F(1,2)],[F(3,5),F(1,5),F(1,10),F(1,10)]]
    def norm(w):return [v/sum(w) for v in w]
    marginal=norm([a+b for a,b,_,_ in rows])
    correct=norm([w*b/(a+b) for w,(a,b,_,_) in zip(marginal,rows)])
    twice=norm([w*r[1] for w,r in zip(marginal,rows)])
    assert correct==[F(1,2)]*2 and twice==[F(3,11),F(8,11)]
    print('Correct posterior',correct,'if counted twice',twice)
if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    risk()
