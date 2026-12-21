"""A direct history can carry zero information about the validity of a
paired predictor. Exact examples and full event tree for one-way expiry."""
from fractions import Fraction as F
from itertools import product

def main():
    paid=[F(k,100) for k in (49,1,1,49)]
    direct=[F(k,100) for k in (1,49,49,1)]
    for role in (0,1):
        for label in (0,1):
            def probability(q):return sum(v for z,v in enumerate(q) if (z>>(1-role))&1==label)
            assert probability(paid)==probability(direct)==F(1,2)
    # Prior 1/2, first fails. When a common paid probe makes the second
    # outcome available it can distinguish two equal-marginal models.
    for z,w in [(0,F(49,50)),(1,F(1,50))]:
        assert paid[z]/(paid[z]+direct[z])==w
    # For first role zero, a competing stream rescues with probability 1/5.
    assert F(1,50)*paid[1]+F(49,50)*direct[1]>F(1,5)
    assert F(49,50)*paid[1]+F(1,50)*direct[1]<F(1,5)
    # Exact enumeration of paths with a change after observations 1..t.
    h=F(1,16)
    for path in product(range(4),repeat=5):
        live=F(1)
        for t,z in enumerate(path,1):
            live=(1-h)*live*paid[z]/(live*paid[z]+(1-live)*direct[z])
            paths=[]
            for end in range(1,t+1):
                mass=h*(1-h)**(end-1)
                for k,y in enumerate(path[:t]):mass*=(paid if k<end else direct)[y]
                paths.append(mass)
            survivor=(1-h)**t
            for y in path[:t]:survivor*=paid[y]
            assert live==survivor/(survivor+sum(paths))
    print('Equal marginal odds, opposing actions on shared evidence, 1024 exact change histories')
if __name__=='__main__':main()
