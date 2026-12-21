"""A loss limit for an allocation with identical orders need not hold after
changing the order. This counterexample does not require archive labels."""
from itertools import product
def pay(action,draw,bits):
    first=action%2
    hit=bits[first ^ int(draw>=(1 if action>=2 and not bits[first] else 19))]
    return int(hit)

def losses(a,b):
    return set(pay(a,t,z)-pay(b,t,z) for t in [0,1,19] for z in product((0,1),repeat=2))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    assert min(losses(2,0))==0 and min(losses(0,2))==-1
    assert min(losses(3,2))==min(losses(1,0))==-1
    # Both arms inspect stream zero, switch first file on both streams.
    assert sum(min(losses(a,b)) for a,b in [(3,2),(1,0)])==-2
    assert pay(3,0,[1,0])+pay(1,0,[1,0])==0
    assert pay(2,0,[1,0])+pay(0,0,[1,0])==2
    print('Identical inspection location, different orders, possible loss 21 credits in one step.')
