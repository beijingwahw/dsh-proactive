"""Independent posterior odds and cost-aware action opportunity check."""
from pathlib import Path
import sys
from functools import lru_cache
from itertools import product
sys.path.append(str(Path(__file__).resolve().parent.parent/'phase3-batch108'))
from forecast import KEEP, advance, law, probability, GRID

# (switching mass, successes, misses, probability of the pooled expert)
initial=((1/6,)*6,0,0,.5)


def project(state):
    m,s,f,w=state
    return advance(m,None),s,f,w*KEEP+(1-KEEP)*.5


def experts(state):
    m,s,f,w=state
    return (1+s)/(2+s+f),probability(m)


def forecast(state):
    stable,changing=experts(state)
    return state[3]*stable+(1-state[3])*changing


def condition(state,label):
    m,s,f,w=state
    pooled,changing=experts(state)
    a=w*(pooled if label else 1-pooled)
    b=(1-w)*(changing if label else 1-changing)
    den=m[label]+m[2+label]+m[4+label]
    posterior=tuple(x/den if i%2==label else 0. for i,x in enumerate(m))
    return posterior,s+label,f+1-label,a/(a+b)


def step(state,label,tracking=True):
    if not tracking:
        return (advance(state[0],label),0,0,.5)
    return project(state if label is None else condition(state,label))


def example(seq):
    s=initial
    for y in seq:
        s=project(s)
        if y!='-':
            s=condition(s,int(y))
    return project(s)


@lru_cache(1024)
def reserve(masses,histories,horizon,tracking):
    assert 1<=horizon<=5
    @lru_cache(None)
    def state(i,path):
        if path:
            m,w,*_=state(i,path[:-1])
            code=path[-1]
            m=step(m,code-2 if code>=2 else None,tracking)
            w=(w+(int(code!=0),))[-32:]
        else:
            m,w=masses[i],histories[i]
        pc=(sum(w)+1)/(len(w)+2)
        p=forecast(m) if tracking else probability(m[0])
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
