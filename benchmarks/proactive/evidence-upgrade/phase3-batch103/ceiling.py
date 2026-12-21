"""Exact fixed-calendar bound for each original active split state, with a feasible witness."""
from collections import defaultdict
from itertools import combinations
from grade_study import base, development, here
from diagnostics import receipts


def evaluate(root,panel,report):
    data = base.read_corpus(here if panel == 'primary' else development)
    originals = receipts(root,'active')
    return calculate(data,originals,report)


def calculate(data,originals,report):
    result = {}
    for provider,windows in data['streams'].items():
        used = defaultdict(int)
        blocks = {}
        weekly_returns = defaultdict(list)
        for w in windows:
            if not w['candidates']:
                continue
            at = w['at']
            start = base.period(at)
            d = originals[provider,at]
            if at <= base.split:
                used[start] += int(d['chosenModel'] != base.skip)
                continue
            b = blocks.setdefault(start,dict(start=start,credits=2-used[start],detectable=[],witness=[]))
            assert 0 <= b['credits'] <= 2
            hits = []
            returns = []
            for name, version in w['candidates']:
                _, outcome = base.label(data,provider,w,name)
                returns.append(outcome['hit']-base.price)
                if outcome['hit']:
                    hits.append(dict(name=name,version=version,digest=data['members'][name+'@'+version]['digest']))
            weekly_returns[start].append(max(returns))
            if hits:
                b['detectable'].append(dict(at=at,receipt=d['id'],candidates=hits))
                if len(b['witness']) < b['credits']:
                    b['witness'].append(dict(at=at,**hits[0]))
        alerts = sum(min(b['credits'],len(b['detectable'])) for b in blocks.values())
        assert alerts == sum(len(b['witness']) for b in blocks.values())
        maximum = alerts*(1-base.price)
        # Enumerate every feasible subset of paid weeks, including a zero-read choice.
        exact = sum(max(sum(chosen) for k in range(b['credits']+1) for chosen in combinations(weekly_returns[t],k))
                    for t,b in blocks.items())
        assert maximum == exact
        headroom = {k:maximum-report['controls'][provider][k]['evaluation']['net'] for k in ('full','frozen')}
        assert min(headroom.values()) >= 0
        result[provider] = dict(detectableWeeks=sum(len(b['detectable']) for b in blocks.values()),
            maxAlerts=alerts,maxNet=maximum,headroom=headroom,periods=list(blocks.values()))
    return result
