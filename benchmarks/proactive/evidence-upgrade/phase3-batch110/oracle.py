"""Direct enumeration of a paid rescue versus the same 48-bit action draw.
Use posterior matrix checks and update the action-conditioned reference path."""
from functools import lru_cache
from itertools import product
from pathlib import Path
import sys
sys.path.append(str(Path(__file__).resolve().parent.parent/'phase3-batch108'))
from forecast import advance, law, probability, GRID


@lru_cache(1024)
def reserve(masses,histories,horizon):
    assert 1<=horizon<=5
    @lru_cache(None)
    def state(i,path):
        if path:
            m,w,*_=state(i,path[:-1])
            code=path[-1]
            m=advance(m,code-2 if code>=2 else None)
            w=(w+(int(code!=0),))[-32:]
        else:
            m,w=masses[i],histories[i]
        pc=(sum(w)+1)/(len(w)+2)
        p=probability(m)
        return m,w,p*pc,((0,1-pc),(2,pc*(1-p)),(3,pc*p))

    @lru_cache(None)
    def visit(x,y):
        _,_,p,a=state(0,x)
        _,_,q,b=state(1,y)
        before=law(p,q)
        target=int(before[1]>before[0])
        now=paid=wait=spend=0.
        for (u,pu),(v,pv) in product(a,b):
            hits=(int(u==3),int(v==3))
            posterior=[p,q]
            posterior[target]=hits[target]
            cut=(1 if posterior[1]>posterior[0] else 19)*GRID//20
            original=int(GRID*before[0])
            points=sorted({0,cut,original,GRID})
            for lo,hi in zip(points,points[1:]):
                old,new=int(lo>=original),int(lo>=cut)
                assert new==old or (old==target and not hits[target])
                weight=(hi-lo)/GRID*pu*pv
                now+=weight*hits[old]
                paid+=weight*hits[new]
                if len(x)+1<horizon:
                    val,used=visit(x+(u if not old else int(u!=0),),y+(v if old else int(v!=0),))
                    wait+=weight*val
                    spend+=weight*used
        net=10.5*(paid-now)-.4
        if not x:
            return dict(now=now,paid=paid,target=target,gain=net,wait=wait,spend=spend)
        return (net,1.) if net>wait+1e-12 else (wait,spend)
    result=visit((),())
    state.cache_clear()
    visit.cache_clear()
    return result


def fixture(seq,h):
    masses=[advance((1/6,)*6,None)]*2
    for code in seq:
        k='abcd'.index(code)
        masses=[advance(x,k%2 if k//2==i else None) for i,x in enumerate(masses)]
    return reserve(tuple(masses),((1,)*len(seq),)*2,h)
