"""Independent examples before connecting the daily controller."""
from fractions import Fraction as F

def main():
    low,high=1,19
    def result(a,draw,v):
        return v[int(draw>=(low if a and not v[0] else high))]
    # Direct miss on stream zero, probe stream one, no rescue there.
    worlds=[((False,other),(True,False)) for other in [False,True]]
    def delta(w):
        return 105*sum(int(result(i==1,10,v))-int(result(i==0,10,v)) for i,v in enumerate(w))
    assert [delta(w) for w in worlds]==[0,-105]
    floor=min(map(delta,worlds))
    assert floor-105 < -113
    # A fee is paid even on the adverse branch. A second read of the same
    # operation cannot release another 105 tenths.
    assert [delta(w)-4 for w in worlds]==[-4,-109]
    assert -4-105>=-113 and -109-105 < -113
    assert -4+105>delta(worlds[0])-4
    # With 80% no rescue, improvement .8 pays for a .4 query, .3 cannot.
    assert F(4,5)*F(8,10)-F(4,10)==F(6,25)
    assert F(4,5)*F(3,10)-F(4,10)<0
    print('Same disclosure, two possible deltas. Release once only, charge every new query.')
if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
