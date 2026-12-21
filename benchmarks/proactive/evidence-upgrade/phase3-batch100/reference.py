"""Independent finite-horizon scorer; never call the TypeScript allocator."""
from collections import defaultdict
from functools import lru_cache
import math

week = 604800000
epoch = 3 * 86400000
price = .25
skip = '@skip'


def period(at):
    return epoch + (at-epoch)//(8*week)*(8*week)


def decision(at, upstream, forecast, base, reason, facts, past, mode):
    start = period(at)
    left = 7 - (at-start)//week
    used = sum(row['at'] >= start and row['choice'] != skip for row in past)
    available = max(0, 2-used)
    recent = [row for row in past if row['at'] >= at-24*week]
    weeks = min(24, (at-past[0]['at'])//week) if past else 0
    values = [max(0, max(row['predictions'].values())-price) for row in recent] + [0]*(weeks-len(recent))
    @lru_cache(None)
    def optimum(time, credits):
        if time <= 0 or credits <= 0 or not values: return 0
        defer = optimum(time-1,credits)
        after = optimum(time-1,credits-1)
        return sum(max(defer, after + v) for v in values) / len(values)
    def charge(time, credits):
        return optimum(time,credits)-optimum(time,credits-1) if credits>0 else 0
    threshold = charge(left,available)
    next_threshold = charge(left-1,available-1) if available>=2 and left else 0
    names = sorted(set(forecast)-{skip})
    bonuses = dict.fromkeys(names,0.)
    if mode == 'evidence' and weeks and left and available>=2:
        current_major = upstream.split('.')[0]
        sequences = defaultdict(list)
        for row in facts: sequences[row['name']].append(row)
        for n in names:
            outcomes = [[],[]]
            seq = sequences[n]
            for a,b in zip(seq,seq[1:]):
                if a['upstream'].split('.')[0] == b['upstream'].split('.')[0] == current_major:
                    outcomes[a['hit']].append(b['hit'])
            if not all(outcomes): continue
            miss, hit = [(1+sum(sample))/(2+len(sample)) for sample in outcomes]
            p = forecast[n]
            mean = miss*(1-p) + hit*p
            for row in recent:
                predictions = row['predictions']
                if n not in predictions or row['version'].split('.')[0]!=current_major: continue
                alternative = max([price+next_threshold]+[v for k,v in predictions.items() if k not in (n,skip)])
                # Expected gain of switching after seeing the outcome.
                if mean >= alternative:
                    gain = (1-p)*max(0,alternative-miss) + p*max(0,alternative-hit)
                else:
                    gain = (1-p)*max(0,miss-alternative) + p*max(0,hit-alternative)
                bonuses[n] += gain/weeks
    choice, why = base, reason
    if not available: choice,why = skip,'period-budget-exhausted'
    elif mode!='arrival' and reason in ('price','positive-margin'):
        bids = {n:forecast[n]+bonuses[n]-price for n in names}
        best = names[0]
        for n in names[1:]:
            if bids[n] > bids[best]+1e-12: best=n
        choice = best if bids[best]>1e-12 and bids[best]+1e-12>=threshold else skip
        if choice!=base: why = 'reserve-for-later' if choice==skip else 'decision-information-value'
    contract = dict(periodWeeks=8,maxReads=2,allocation=mode,periodStart=start,weeksLeft=left,reserved=used,
                    available=available,sampleWeeks=weeks,sources=[r['id'] for r in recent],
                    marginalCost=threshold,nextMarginalCost=next_threshold,bonuses=bonuses,baseChoice=base,baseReason=reason)
    return choice,why,contract


def compare_contract(actual, expected):
    assert actual.keys()==expected.keys()
    for k,v in expected.items():
        if k == 'bonuses':
            assert actual[k].keys()==v.keys() and all(math.isclose(actual[k][n],v[n],abs_tol=1e-12) for n in v), k
        elif k in ('marginalCost','nextMarginalCost'): assert math.isclose(actual[k],v,abs_tol=1e-12),k
        else: assert actual[k]==v,k
