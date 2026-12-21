"""Independent oracle. Enumerate latent outcomes before the action draw.
World predictions use all purchased information. The actor only sees the
filtered conditional forecast. A second actor omits the extra label.
"""
from functools import lru_cache
from itertools import product
from pathlib import Path
import sys
sys.path.append(str(Path(__file__).resolve().parent.parent/'phase3-batch111'))
from oracle import step, law, initial, project, forecast, GRID


@lru_cache(1024)
def solve(masses,history,horizon,*,audit=True):
    assert 1<=horizon<=5

    @lru_cache(None)
    def node(i,path):
        if path:
            m,w,*_=node(i,path[:-1])
            code=path[-1]
            m=step(m,code-2 if code>=2 else None)
            w=(w+(int(code>0),))[-32:]
        else:
            m,w=masses[i],history[i]
        c=(1+sum(w))/(2+len(w))
        p=forecast(m)
        return m,w,p,c*p,((0,1-c),(2,c*(1-p)),(3,c*p))

    def close(paths,action,purchase,pair):
        # Changed but hidden becomes 1. Unchanged stays 0.
        return tuple(path+(v if i in (action,purchase) else int(v>0),)
                     for i,(path,v) in enumerate(zip(paths,pair)))

    def outcomes(paths):
        return product(node(0,paths[0])[4],node(1,paths[1])[4])

    @lru_cache(None)
    def paid(paths,target,shadow,ratio_a,ratio_b,stopped):
        # Two different action laws can see the exact same possible world.
        x,y=(node(i,p)[3] for i,p in enumerate(paths))
        f=node(target,paths[target])[2]
        _,_,g,other,_=node(target,shadow)
        blind=law(other,y) if target==0 else law(x,other)
        full=law(x,y)
        restricted=audit and (stopped or (ratio_a<=ratio_b and full[target]<blind[target]))
        rules=(blind if restricted else full,blind)
        out=[w[0]*x+w[1]*y for w in rules]
        if len(shadow)==horizon-1:
            return tuple(out)
        for (u,pu),(v,pv) in outcomes(paths):
            for j in (0,1):
                a,b=ratio_a,ratio_b
                code=(u,v)[target]
                if j!=target:
                    code=int(code>0)
                elif code>=2:
                    a*=f if code==3 else 1-f
                    b*=g if code==3 else 1-g
                sub=paid(close(paths,j,None,(u,v)),target,shadow+(code,),a,b,stopped or a<b)
                for k,w in enumerate(rules):
                    out[k]+=pu*pv*w[j]*sub[k]
        return tuple(out)

    @lru_cache(None)
    def before(paths):
        x,y=(node(i,p)[3] for i,p in enumerate(paths))
        prior=law(x,y)
        now=[0.]*3
        goals=[0.]*3
        masked=[0.]*3
        wait=spend=0.
        for (u,pu),(v,pv) in outcomes(paths):
            hit=(int(u==3),int(v==3))
            for k,target in enumerate((None,0,1)):
                w=prior
                if target is not None:
                    scores=[x,y]
                    scores[target]=hit[target]
                    c=(1 if scores[1]>scores[0] else 19)*GRID//20/GRID
                    w=(c,1-c)
                for act in (0,1):
                    p=pu*pv*w[act]
                    now[k]+=p*hit[act]
                    if len(paths[0])+1>=horizon:
                        continue
                    next_paths=close(paths,act,target,(u,v))
                    if target is not None and target!=act and (u,v)[target]:
                        alt=close(paths,act,None,(u,v))[target]
                        value,omit=paid(next_paths,target,alt,1.,1.,False)
                    else:
                        value,option,used=before(next_paths)
                        omit=value
                        if k==0:
                            wait+=p*option
                            spend+=p*used
                    goals[k]+=p*value
                    masked[k]+=p*omit
        sums=[a+b for a,b in zip(goals,now)]
        gain=[0.]+[10.5*(s-sums[0])-.4 for s in sums[1:]]
        best=2 if gain[2]>gain[1]+1e-12 else 1
        buy=gain[best]>wait+1e-12
        if not paths[0]:
            return dict(immediate=now,goals=sums,raw=gain,wait=wait,spend=spend,
                        masked=[a+b for a,b in zip(masked,now)])
        return sums[0],gain[best] if buy else wait,1. if buy else spend

    result=before(((),()))
    before.cache_clear()
    paid.cache_clear()
    node.cache_clear()
    return result


def witness(seq,h,*,audit=True):
    m=[project(initial)]*2
    for c in seq:
        label='abcd'.index(c)
        m=[step(x,label%2 if i==label//2 else None) for i,x in enumerate(m)]
    return solve(tuple(m),((1,)*len(seq),)*2,h,audit=audit)
