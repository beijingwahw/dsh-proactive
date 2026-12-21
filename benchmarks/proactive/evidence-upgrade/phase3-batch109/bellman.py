"""Independent finite-horizon solver. Enumerate ground truth before choosing
an action. A policy may only condition on its own inspection and feedback."""
from functools import lru_cache
from itertools import product
from pathlib import Path
import sys

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'phase3-batch108'))
from forecast import advance, law, probability, GRID


def solve(masses, histories, horizon):
    assert 1 <= horizon <= 5
    # A path consists of outcomes: unchanged, changed but hidden, fail, pass.
    @lru_cache(None)
    def state(i, path):
        if not path:
            mass, bits = tuple(masses[i]), tuple(histories[i][-32:])
        else:
            m, w, *_ = state(i, path[:-1])
            code = path[-1]
            mass = advance(m, code-2 if code>=2 else None)
            bits = (w+(int(code>0),))[-32:]
        rate = (1+sum(bits))/(2+len(bits))
        ok = probability(mass)
        return mass, bits, rate*ok, ((0,1-rate),(2,rate*(1-ok)),(3,rate*ok))

    @lru_cache(None)
    def visit(xs,ys,available):
        _,_,x,px = state(0,xs)
        _,_,y,py = state(1,ys)
        weights = law(x,y)
        now = [weights[0]*x+weights[1]*y,0.,0.]
        actions = 3 if available else 1
        # Two observation outcomes per query. Strict comparisons retain the
        # first scope on ties. The inspected score is 0 or 1.
        if available:
            for i,q in enumerate((x,y)):
                for ok,p in enumerate((1-q,q)):
                    g = [x,y]
                    g[i] = ok
                    best = int(g[1]>g[0])
                    c = (1 if best else 19)*GRID//20/GRID
                    now[i+1] += p*(c*g[0]+(1-c)*g[1])
        qvalues = [10.5*g-(.4 if i else 0.) for i,g in enumerate(now)]
        wait, spend = qvalues[0], 0.
        if len(xs)+1 < horizon:
            for (a,pa),(b,pb) in product(px,py):
                for choice in range(actions):
                    scores=[x,y]
                    if choice:
                        scores[choice-1]=int((a,b)[choice-1]==3)
                        cut = (1 if scores[1]>scores[0] else 19)*GRID//20/GRID
                    else:
                        cut = weights[0]
                    for arm,w in enumerate((cut,1-cut)):
                        mass = pa*pb*w
                        u = a if arm==0 or choice==1 else int(a>0)
                        v = b if arm==1 or choice==2 else int(b>0)
                        blind, best, used = visit(xs+(u,),ys+(v,),available and not choice)
                        qvalues[choice] += mass*blind
                        if not choice:
                            wait += mass*best
                            spend += mass*used
        best = 2 if qvalues[2]>qvalues[1]+1e-12 else 1
        buy = available and qvalues[best]>wait+1e-12
        if not xs:
            return dict(immediate=now, goals=[(v+(.4 if i else 0.))/10.5 for i,v in enumerate(qvalues)],
                        wait=wait-qvalues[0], spend=spend, raw=[v-qvalues[0] for v in qvalues])
        return qvalues[0], qvalues[best] if buy else wait, 1. if buy else spend

    result = visit((),(),True)
    state.cache_clear()
    visit.cache_clear()
    return result


def fixture(seq,h):
    m = [advance((1/6,)*6,None)]*2
    for c in seq:
        label = 'abcd'.index(c)
        m = [advance(x, label%2 if i==label//2 else None) for i,x in enumerate(m)]
    return solve(m, [[1]*len(seq)]*2,h)

