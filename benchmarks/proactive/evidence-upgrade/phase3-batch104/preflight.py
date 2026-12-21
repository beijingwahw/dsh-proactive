"""Necessary conditions for cold starts. Only publication timestamps, names and versions enter."""
from collections import defaultdict

week = 604800000
epoch = 3*86400000


def discovery_bound(grouped):
    # One probe per consumer for life, at most one per two-credit block. Maximum bipartite matching.
    assigned = {}
    def assign(period, visited):
        for name in sorted(grouped[period]):
            if name in visited:
                continue
            visited.add(name)
            if name not in assigned or assign(assigned[name],visited):
                assigned[name] = period
                return True
        return False
    for period in sorted(grouped):
        assign(period,set())
    return dict(sorted(assigned.items()))


def evaluate(streams,split):
    out = {}
    for provider,windows in streams.items():
        groups = defaultdict(set)
        possible = set()
        counts = dict(training=0,evaluation=0)
        offered = set()
        for w in windows:
            at = w['at']
            names = set()
            for name,v in w['candidates']:
                offered.add(name)
                consumer = int(v.split('.')[0])
                upstream = int(w['version'].split('.')[0])
                if consumer < upstream:
                    possible.add(name)
                if consumer == upstream and v != w['version']:
                    possible.add(name)
                    names.add(name)
            if names:
                counts['training' if at<=split else 'evaluation'] += 1
                groups[(at-epoch)//(8*week)].update(names)
        witness = discovery_bound(groups)
        out[provider] = dict(discoveryWindows=counts,maxDiscoveries=len(witness),relaxedMatching=witness,
            coldStartPossible=sorted(possible),unreachableFromEmpty=sorted(offered-possible))
    return out


def cases():
    assert len(discovery_bound({1:{'a','b'},2:{'a'}})) == 2
    assert len(discovery_bound({1:{'a','b'}})) == 1
    assert len(discovery_bound({1:{'a'},2:{'a'}})) == 1
    s = {'p':[dict(at=epoch,version='9.0.0',candidates=[('a','9.0.0'),('b','8.0.0'),('c','10.0.0')])]}
    r = evaluate(s,epoch)['p']
    assert r['maxDiscoveries'] == 0 and r['coldStartPossible'] == ['b'] and r['unreachableFromEmpty'] == ['a','c']
