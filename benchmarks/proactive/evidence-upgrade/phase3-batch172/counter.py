"""Observable subsets are not point counterfactuals. Use integer tenths."""
from fractions import Fraction as F
from itertools import product

def payoff(selected,z):
    # Both streams dispatch role 0, redirect on a paid miss, middle draw.
    return sum(105*int(x or (j==selected and y))-22-4*(j==selected)
               for j,(x,y) in enumerate(z))


def possible(evidence):
    worlds=[list(product(*[(False,True) if b is None else [b] for b in row])) for row in evidence]
    values=[payoff(1,z)-payoff(0,z) for z in product(*worlds)]
    return [min(values),max(values)]


if __name__=='__main__':
    assert possible([(False,True),(False,None)])==[-105,0]
    assert possible([(False,False),(False,None)])==[0,105]
    assert possible([(False,True),(True,None)])==[-105,-105]
    # Future action switches after a previously unseen disclosure.
    # The one hidden bit is shared by today's and tomorrow's payoff.
    worlds=[(105*int(z),-105*int(z)) for z in [False,True]]
    assert {sum(path) for path in worlds}=={0}
    assert min(x for x,_ in worlds)+min(y for _,y in worlds)==-105
    assert F(105,105+210)==F(1,3)
    print('Factual intervals [-105,0], [0,105], [-105,-105]. Coupled future cancellation [0,0].')
