"""Exact example of a spurious difference under an uncontrolled second read.
A second counterexample checks why a chosen label is not a common label."""
from itertools import product

def dispatch(values,first,draw,paid):
    inspected=values[first] if paid else None
    action=first^int(draw>=(1 if inspected is False else 19))
    return action,values[action],inspected

def main():
    # First answer changes the next purchase but has no immediate or delayed
    # reward in the absence of that second purchase.
    score=lambda write,second:105*int(second)-4*(1+int(second))
    assert score(True,True)-score(False,False)==101
    for second in (False,True):assert score(True,second)==score(False,second)
    # Using the observed hit as the shared update leaks treatment into learning.
    assert dispatch([False,True],0,10,False)[1] is False
    assert dispatch([False,True],0,10,True)[1] is True
    for z,f,d in product(product([False,True],repeat=2),range(2),range(20)):
        actual,hit,probe=dispatch(z,f,d,True)
        reference=f^int(d>=19)
        reconstructed=hit if actual==reference else probe
        assert reconstructed==dispatch(z,f,d,False)[1]
    print('Second purchase creates 10.1 false attribution. Verified 160 direct outcome reconstructions.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
