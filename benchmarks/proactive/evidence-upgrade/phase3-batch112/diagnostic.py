"""Price the purchased label by enumerating joint outcomes and the actual action separately."""
from functools import lru_cache
from itertools import product
from pathlib import Path
import sys
sys.path.append(str(Path(__file__).resolve().parent.parent/'phase3-batch111'))
from oracle import initial, step, project, forecast, law


@lru_cache(2048)
def quote(masses, histories, horizon, target):
    assert 1 <= horizon <= 4
    incumbent = 1-target

    @lru_cache(None)
    def state(i,path):
        if path:
            m,w,*_ = state(i,path[:-1])
            code = path[-1]
            m = step(m, None if code<2 else code-2)
            w = (w+(int(code!=0),))[-32:]
        else:
            m,w = masses[i],histories[i]
        p = (1+sum(w))/(2+len(w))
        q = forecast(m)
        return m,w,p*q,((0,1-p),(2,p*(1-q)),(3,p*q))

    def dist(paths):
        return law(*(state(i,p)[2] for i,p in enumerate(paths)))

    def successors(paths, purchase):
        # Full world draws are integrated out before any later choice.
        weights = dist(paths)
        grouped = {}
        for pair in product(*(state(i,p)[3] for i,p in enumerate(paths))):
            for act,prob in enumerate(weights):
                obs = tuple(v if i==act or (purchase and i==target) else int(v!=0)
                            for i,(v,_) in enumerate(pair))
                grouped[obs] = grouped.get(obs,0)+prob*pair[0][1]*pair[1][1]
        for obs,w in grouped.items():
            yield tuple(p+(v,) for p,v in zip(paths,obs)),w

    @lru_cache(None)
    def follow(paths):
        vals = [sum(w*state(i,paths[i])[2] for i,w in enumerate(dist(paths)))]
        if len(paths[0])<horizon:
            vals += later(paths,False)
        return vals

    def later(paths, purchase):
        result = [0.]*(horizon-len(paths[0]))
        for ps,w in successors(paths,purchase):
            for i,y in enumerate(follow(ps)):
                result[i] += w*y
        return result

    def uplift(paths):
        return [a-b for a,b in zip(later(paths,True),later(paths,False))]

    root = ((),())
    delta = uplift(root)
    wait = spend = 0.
    if horizon>1:
        for ps,w in successors(root,False):
            if ps[incumbent][0]>=2 and dist(ps)[incumbent]>.5:
                net = 10.5*sum(uplift(ps))-.4
                if net>1e-12:
                    wait += w*net
                    spend += w
    out = dict(steps=delta,gain=10.5*sum(delta)-.4,wait=wait,spend=spend)
    follow.cache_clear()
    state.cache_clear()
    return out


def witness(seq,h=4):
    masses = [project(initial)]*2
    for c in seq:
        x = 'abcd'.index(c)
        masses = [step(m,x%2 if i==x//2 else None) for i,m in enumerate(masses)]
    if forecast(masses[1])>forecast(masses[0]):
        return quote(tuple(masses),((1,)*len(seq),)*2,h,0)

