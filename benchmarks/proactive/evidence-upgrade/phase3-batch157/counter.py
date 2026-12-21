"""A pathwise failure of unguarded learning, including the previous archived tail."""
from itertools import product
from pathlib import Path
import sys,json
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch156'))

def orders(bits):
    # An OR decision with probabilities ranked in the reverse of storage order.
    for order in (range(len(bits)),reversed(range(len(bits)))):
        yield next((t for t,k in enumerate(order,1) if bits[k]),len(bits))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    assert tuple(orders([True]+[False]*7))==(1,8)
    assert max(b-a for bits in product((0,1),repeat=8) for a,b in [tuple(orders(bits))])==7
    from miscalibration import assess
    report=assess()
    assert report['laws']['all']['minSaved']==-6 and report['laws']['reversed']['expectedSaved']<0
    print('Unrestricted predictions cost 7 extra reads in the toy example and up to 6 in the frozen tail.')
