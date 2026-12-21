"""Independent decision scorer. Integrate raw outcomes by dispatch interval,
then propagate the *distribution* of the best available read with max convolution.
No model instance, chosen action, future outcome or reported value is an input.
"""
import sys
from collections import defaultdict
from functools import lru_cache
from itertools import product
from math import fsum
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'phase3-batch160'))
from grade import base, GRID, LO, HI, check, start, sha
from enumerate_design import compute, sampler

BINS = [(0, LO), (LO, HI), (HI, GRID)]
TOL = 1e-10


def outcomes(a, z):
    role = a % 2
    cut = LO if a >= 2 and not base.bit(z, role) else HI
    for left, right in BINS:
        chosen = role ^ int(left >= cut)
        hit = base.bit(z, chosen)
        ref = role ^ int(left >= HI)
        message = z if a >= 2 and chosen != role else 4 + 2*chosen + hit
        yield ((right-left)/GRID, (105*hit - 22 - 4*int(a >= 2))/10,
               message, 4 + 2*ref + base.bit(z, ref))


# Mean reward conditioned on the true joint state, independent of any forecast.
UTILITY = [[fsum(p*r for p,r,_,_ in outcomes(a,z)) for z in range(4)] for a in range(4)]


def values(q):
    return [fsum(x*y for x,y in zip(row,q,strict=True)) for row in UTILITY]


@lru_cache(maxsize=4096)
def local(weights, writing):
    law = base.forecast(base.cells, weights)
    immediate = values(law)
    result = []
    utilities = {}
    for a in range(4):
        mass = defaultdict(float)
        for z, q in enumerate(law):
            for p, _, symbol, ref in outcomes(a,z):
                mass[symbol if writing else ref] += p*q
        assert abs(fsum(mass.values())-1) < 1e-12
        mean = 0.
        options = defaultdict(float)
        for symbol, prob in mass.items():
            if symbol not in utilities:
                w = base.update(base.cells, weights, symbol)
                utilities[symbol] = values(base.forecast(base.cells, w))
            u = utilities[symbol]
            direct = max(u[:2])
            mean += prob*direct
            options[max(u)-direct] += prob
        result.append((immediate[a], mean, tuple(options.items())))
    return result


def solve(masses, horizon, writing, start_at):
    predictions = [base.forecast(base.cells,w) for w in masses]
    n = len(masses)
    streams = [local(tuple(w), writing) for w in masses]
    pref = [int(q[1] > q[2]+1e-12) for q in predictions]
    candidates = []
    # At most one paid arm. Memoize repeated prefixes, not whole panels.
    @lru_cache(None)
    def distribution(actions):
        if not actions:
            return ((0., 1.),)
        dist = defaultdict(float)
        for x, p in distribution(actions[:-1]):
            for y,q in streams[len(actions)-1][actions[-1]][2]:
                dist[max(x,y)] += p*q
        return tuple(dist.items())

    for selected in [None] + [(j+start_at)%n for j in range(n)]:
        for bits in product((0,1), repeat=n):
            a = tuple((b^pref[j])+2*int(j==selected) for j,b in enumerate(reversed(bits)))
            now = fsum(streams[j][k][0] for j,k in enumerate(a))
            future = 0.
            if horizon == 2:
                future = fsum(streams[j][k][1] for j,k in enumerate(a))
                future += fsum(v*p for v,p in distribution(a))
            candidates.append(dict(actions=list(a),selected=selected,now=now,next=future,value=now+future))
    distribution.cache_clear()
    best = max(c['value'] for c in candidates)
    k = next(i for i,c in enumerate(candidates) if c['value'] >= best-TOL)
    return dict(version='joint-inspection.v1', horizon=horizon,learnPairs=writing,start=start_at,
                forecasts=predictions,candidates=candidates,chosen=k,
                probabilities=[int(i==k) for i in range(len(candidates))])


def plan(states,mode,i,orders,spent,coin):
    n = len(states)
    phase = 'train' if i<32 else 'collect' if i<48 else 'test'
    offset = (i-32)%n if i>=32 else 0
    masses = [s['direct' if phase=='test' and mode=='blind' else 'allocation'] for s in states]
    joint = collection = design = selected = None
    if phase=='test':
        horizon = 1 if mode in ('myopic','hold') or i==95 else 2
        joint = solve(masses, horizon, mode in ('joint','myopic'), offset)
        chosen = joint['candidates'][joint['chosen']]
        first = [a%2 for a in chosen['actions']]
        selected = chosen['selected']
    else:
        ref = [base.forecast(base.cells,s['direct']) for s in states]
        first = orders if i<32 else [int(q[1]>q[2]+1e-12) for q in ref]
        if phase=='collect':
            design = compute(states, first)
            greedy,selected,probs = sampler([x['moving'] for x in design],offset,coin)
            collection = dict(greedy=greedy,selected=selected,probabilities=probs)
    quotes = [base.quote(w,j) for w,j in zip(masses,first,strict=True)]
    probs = collection['probabilities'] if collection else [int(j==selected) for j in [None,*range(n)]]
    return dict(version='joint-trial.v1',index=i,phase=phase,model=base.model,mode=mode,orders=orders,
                coin=coin,remaining=64-spent,quotes=quotes,design=design,collection=collection,
                joint=joint,selected=selected,ordering=[[.5,.5] if i<32 else [1-j,j] for j in first],
                readProbabilities=probs)


def learn(states,mode,i,samples):
    if i>=48:
        if mode=='hold':
            return states
        if mode in ('blind','single'):
            samples=[dict(s,disclosed=None) for s in samples]
    return base.advance(states,'myopic',i,samples)

