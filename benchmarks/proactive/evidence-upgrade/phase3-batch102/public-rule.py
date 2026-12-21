"""Post hoc public-metadata comparator. The actor receives no outcomes or past labels."""
from collections import Counter
from diagnostics import receipts
from score import base, here, line, previous


def act(upstream, candidates, remaining):
    if not remaining:
        return base.skip
    behind = [name for name, version in candidates if int(line(version)) < int(line(upstream))]
    return min(behind, default=base.skip)


def public_path(windows):
    used = Counter()
    for w in windows:
        if not w['candidates']:
            continue
        block = base.period(w['at'])
        remaining = 2-used[block]
        chosen = act(w['version'], w['candidates'], remaining)
        used[block] += int(chosen != base.skip)
        yield w, chosen, remaining


def evaluate(root, panel):
    data = base.read_corpus(here if panel == 'primary' else previous)
    original = receipts(root, 'rotation-scope')
    result = {}
    for provider, windows in data['streams'].items():
        # Materialize all choices before the scorer is allowed to open a manifest.
        path = list(public_path(windows))
        metrics = {}
        for w, name, remaining in path:
            at = w['at']
            phase = 'training' if at <= base.split else 'evaluation'
            m = metrics.setdefault(phase, dict(windows=0, reads=0, alerts=0, net=0., sameAction=0))
            m['windows'] += 1
            m['sameAction'] += int(name == original[provider, at]['chosenModel'])
            if name != base.skip:
                assert remaining > 0
                _, outcome = base.label(data, provider, w, name)
                m['reads'] += 1
                m['alerts'] += outcome['hit']
                m['net'] += outcome['hit']-base.price
        result[provider] = metrics
    return result


def cases():
    assert act('8.0.0', [('z','7.9.9'),('a','6.0.0'),('b','8.0.0')], 1) == 'a'
    assert act('8.0.0', [('a','8.0.0'),('b','9.0.0')], 2) == base.skip
    assert act('10.0.0', [('a','9.0.0')], 0) == base.skip
    first = base.period(base.split)
    windows = [dict(at=first+i*604800000, version='10.0.0', candidates=[('a','9.0.0')]) for i in (0,1,2,8)]
    assert [choice for _,choice,_ in public_path(windows)] == ['a','a',base.skip,'a']
