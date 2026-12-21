"""Joint path enumeration independent of the planner's difference-of-values recursion.

Integrate one shared hidden world, revealing each controller ONLY its own
selected outcome. The same uniform cell drives both action laws. Even after
their choices diverge, both are scored against the same hidden outcomes.
"""
from functools import lru_cache
from itertools import product
import json
import sys
from forecast import advance, forecast, law, probability
from source import HERE


@lru_cache(None)
def evolve(state, label):
    return advance(state,label)


def distribution(mass, p):
    q = probability(mass)
    return [(None,1-p),(0,p*(1-q)),(1,p*q)]


def reveal(world, outcome, action):
    return tuple(evolve(m,outcome[i] if i==action or action is None else None) for i,m in enumerate(world))


def coupling(masses, histories, h):
    value = [[0.]*h for _ in range(2)]
    nodes = 0

    def walk(true, informed, blind, history, level, weight, target):
        nonlocal nodes
        nodes += 1
        rates = [(1+sum(w))/(2+len(w)) for w in history]

        def cutoff(policy):
            return law(*(rates[i]*probability(policy[i]) for i in range(2)))[0]

        a,b = cutoff(informed),cutoff(blind)
        if level:
            # Shared uniform action cell. Above both cuts both choose 1,
            # below both both choose 0. Only the interval between can differ.
            x,y = [rates[i]*probability(true[i]) for i in range(2)]
            value[target][level-1] += weight*(a-b)*(x-y)
            if level==h:
                return
        pairs = [(0,0,min(a,b)), (1,1,1-max(a,b)), (0,1,max(0,a-b)), (1,0,max(0,b-a))]
        for (x,px),(y,py) in product(distribution(true[0],rates[0]),distribution(true[1],rates[1])):
            event = (x,y)
            successor = reveal(true,event,None)
            rows = tuple((w+(int(event[j] is not None),))[-32:] for j,w in enumerate(history))
            for i,j,p in pairs:
                if not p:
                    continue
                if level==0:
                    # The current law is locked. A duplicate or unchanged
                    # label gives exactly zero lift for this entire subtree.
                    assert i==j
                    if event[1-i] is None:
                        continue
                    informed_next, source = successor,1-i
                else:
                    informed_next, source = reveal(informed,event,i),target
                walk(successor,informed_next,reveal(blind,event,j),rows,level+1,weight*p*px*py,source)

    walk(masses,masses,masses,histories,0,1.,None)
    evolve.cache_clear()
    return value,nodes


def test():
    results = []
    for name in ('dcddcccddc','dccacc','dcdccdcccacc','rolling-left','rolling-right'):
        masses = ((1/6,)*6,)*2
        if name.startswith('rolling'):
            history = ((1,)*32, (0,)+(1,)*31 if name=='rolling-left' else (1,)*31+(0,))
        else:
            for ch in name:
                code = 'abcd'.index(ch)
                masses = tuple(advance(m, code%2 if code//2==i else None) for i,m in enumerate(masses))
            history = ((1,)*len(name),)*2
        action = law(*(probability(m)*( (1+sum(w))/(2+len(w)) ) for m,w in zip(masses,history)))
        direct = forecast(masses,history,action,4)
        paired,nodes = coupling(masses,history,4)
        error = max(abs(x-y) for xs,ys in zip(direct,paired) for x,y in zip(xs,ys))
        assert error < 2e-12, (name,direct,paired,error)
        results.append(dict(name=name,paired=paired,independent=direct,maxError=error,nodes=nodes))
    return results


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    results = test()
    report = HERE/'coupling.json'
    if sys.argv[1:] == ['--record']:
        with report.open('x') as f:
            json.dump(results,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(report.read_bytes())==results
    print(len(results), 'counterexamples', sum(x['nodes'] for x in results), 'nodes',
          max(x['maxError'] for x in results), 'max absolute error')
