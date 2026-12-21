"""Exact values when a purchase can unlock more than one future decision."""
from fractions import Fraction as F
def main():
    # Comparator can rescue with probability .1, competitor with .12.
    # Comparator is a possible rescue with probability .25.
    # Stop using the released unit after the first potential loss.
    marginal=F(21,2)*(F(12,100)-F(1,10))
    survives=1-F(1,4)*(1-F(12,100))
    no_rescue=F(3,5)
    fee=F(2,5)
    def direct(horizon):
        if not horizon:return 0
        return sum((p if event else 1-p)*(q if saved else 1-q)*(
              F(21,2)*(saved-hit)+(0 if event and not saved else direct(horizon-1)))
            for event,p,q,rate in [(False,F(1,4),F(12,100),0),(True,F(1,4),F(12,100),F(2,5))]
            for saved in (False,True) for hit in [rate])
    # Expected rescue of baseline on an ambiguous day is .4.
    for n in range(1,6):
        assert direct(n)==marginal*sum(survives**i for i in range(n))
    assert no_rescue*direct(1)-fee<0<no_rescue*direct(5)-fee
    print('One day and five days net',float(no_rescue*direct(1)-fee),float(no_rescue*direct(5)-fee))
if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
