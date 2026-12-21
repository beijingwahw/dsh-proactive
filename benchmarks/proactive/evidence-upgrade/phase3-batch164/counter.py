"""Exact one-read counterexample from six independent, missing rescue labels."""
from fractions import Fraction as F
from functools import lru_cache

def risk(a,b):
    return F(21*a*b,2*(a+b)) if a*b else F(0)

@lru_cache(None)
def value(a,b,k):
    if min(a,b,k)==0:return risk(a,b)
    return min(risk(a,b),F(2,5)+max(value(a-1,b,k-1),value(a,b-1,k-1)))

def main():
    assert risk(1,5)==F(35,4)
    assert risk(1,5)-risk(1,4)==F(7,20)<F(2,5)
    assert value(1,5,1)==risk(1,5)
    assert value(1,5,2)==F(347,40)<risk(1,5)
    print('Stop',float(risk(1,5)),'one query',float(risk(1,4)+F(2,5)),'optimal two',float(value(1,5,2)))
    # Independence of latent bits does not follow from different operation ids.
    assert {x-x for x in [0,1]}=={0}
    assert {x-y for x in [0,1] for y in [0,1]}=={-1,0,1}

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
