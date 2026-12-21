"""Post-hoc oracle ceilings on the locked test tasks. No policy gets labels.
The decision set is constructed entirely from the two pre-dispatch forecasts.
Only after fixing that set does the diagnostic look at either hidden outcome.
"""
from itertools import product
from collections import Counter
from grade import read, emit, GRID, HI, LO

EPS = 1e-10


def winner(net, start):
    high = max(net)
    if high <= EPS:
        return None
    for delta in range(len(net)):
        j = (delta + start) % len(net)
        if net[j] > 0 and net[j] >= high - EPS:
            return j
    raise AssertionError('no winner')


def reachable(left, right, start):
    # Any winner must at least be able to approach every competitor's
    # floor. Certify tightness constructively, including ties and no-read.
    lo = [min(x, y) for x, y in zip(left, right, strict=True)]
    hi = [max(x, y) for x, y in zip(left, right, strict=True)]
    outer = {j for j, v in enumerate(hi) if v > 0 and v >= max(lo) - EPS}
    if max(lo) <= EPS:
        outer.add(None)
    witness = {winner(corner, start) for corner in product(*zip(lo, hi))}
    # Never declare a loose outer relaxation exact near a tie.
    assert witness == outer, (witness, outer)
    return witness


def decisions(p):
    first = [q['first'] for q in p['reference']]
    n = len(first)
    start = (p['index'] - 32) % n
    def net(key):
        amounts = []
        for j, q in enumerate(p[key]):
            assert q['first'] == first[j]
            v = 10.5 * (HI - LO) / GRID * q['joint'][1 + first[j]] - p['price']
            assert abs(v - q['net']) < 1e-11
            amounts.append(v)
        return amounts
    direct, paired, mixed = map(net, ['reference', 'paired', 'quotes'])
    assert winner(direct, start) == p['mask']
    assert winner(mixed, start) == p['retain']
    assert winner(paired, start) == p['raw']
    allowed = reachable(direct, paired, start)
    assert {p['retain'], p['raw'], p['mask']} <= allowed
    return first, allowed


def calculate():
    assert reachable([1., 2., 3.], [3., 2., 1.], 0) == {0, 1, 2}
    assert reachable([-1., 0.], [-2., 3.], 0) == {1, None}
    assert winner([1., 1.], 1) == 1
    assert winner([0., -1.], 1) is None
    rows = read('logs')
    assert len(rows) == 192
    fixed = [decisions(r['plan']) for r in rows]
    data = read('inputs')
    summary = Counter()
    widths = Counter()
    records = []
    for log, (roles, allowed) in zip(rows, fixed, strict=True):
        p, i, k = log['plan'], log['index'], log['panel']
        benefits = set()
        for j, first in enumerate(roles):
            stream = data['cases'][4*j+k]
            draw = stream['draws'][i][1]
            pair = stream['values'][i]
            if LO <= draw < HI and pair[first] > 1000 >= pair[1-first]:
                benefits.add(j)
        lost = []
        for name, choices in [('direct', {p['mask']}), ('expiry', {p['retain']}),
                              ('endpointOracle', {p['mask'], p['raw']}),
                              ('mixtureOracle', allowed), ('anyReadOracle', set(range(len(roles))))]:
            success = bool(benefits & choices)
            summary[name] += int(success)
            if benefits and not success:
                lost.append(name)
        widths[str(len(allowed))] += 1
        assert None not in allowed  # all force a paid read on this archive
        records.append(dict(panel=k, index=i, allowed=sorted(allowed),
                            rescues=sorted(benefits), missed=lost))
    pooled = read('scores')['pooled']
    for key, mode in [('direct', 'expiry-mask'), ('expiry', 'expiry')]:
        assert pooled[mode]['testReads'] == len(rows)
        assert summary[key] == pooled[mode]['rescues']
    assert summary['anyReadOracle'] >= summary['mixtureOracle'] >= summary['endpointOracle'] >= summary['direct']
    assert summary['mixtureOracle'] >= summary['expiry']
    gap = summary['anyReadOracle'] - summary['expiry']
    outside = summary['anyReadOracle'] - summary['mixtureOracle']
    out = dict(exploratory=True, widths=dict(widths), rescued=dict(summary), missed=gap,
               outsideMixtures=outside, withinMixtures=gap-outside, rows=records)
    print('Retrospective ceilings at fixed roles and paid read count', dict(summary), dict(widths), outside, gap)
    return out


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    emit('frontier', calculate())
