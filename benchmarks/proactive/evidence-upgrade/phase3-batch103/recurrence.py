"""Score original pre-decision repeat probabilities against the later public calendar."""
from collections import defaultdict
from grade_study import base, development, here, slate, week
from diagnostics import receipts


def signature(w):
    return tuple(sorted(slate(w['version'],w['candidates']).items()))


def outcome(signature_by_week, at, weeks_left, observed_until):
    end = at+weeks_left*week
    if end > observed_until:
        return None
    return int(any(signature_by_week[t] == signature_by_week[at] for t in range(at+week,end+1,week)))


def scores(rows):
    if not rows:
        return dict(windows=0)
    n = len(rows)
    hits = sum(r['repeated'] for r in rows)
    def brier(key):
        return sum((r[key]-r['repeated'])**2 for r in rows)/n
    return dict(windows=n,repeats=hits,observedFrequency=hits/n,meanForecast=sum(r['forecast'] for r in rows)/n,
                brier=brier('forecast'),trainingBaselineBrier=brier('trainingFrequency'),neverRepeatBrier=hits/n)


def evaluate(root,panel):
    data = base.read_corpus(here if panel == 'primary' else development)
    original = receipts(root,'active')
    out = {}
    for p,windows in data['streams'].items():
        by_week = {w['at']:signature(w) for w in windows}
        assert list(by_week) == list(range(windows[0]['at'],windows[-1]['at']+week,week))
        train = defaultdict(list)
        rows = []
        censored = 0
        for w in windows:
            at = w['at']
            if not w['candidates']:
                continue
            d = original[p,at]
            ctx = d['context']
            # The same slate means the exact set of names and their lag bits, independent of order and patch.
            left = (base.period(at)+7*week-at)//week
            assert ctx['allocation']['weeksLeft'] == left
            training = at <= base.split
            repeated = outcome(by_week,at,left,base.split if training else windows[-1]['at'])
            if repeated is None:
                censored += int(not training)
            elif training:
                train[left].append(repeated)
            else:
                prior = train[left]
                rows.append(dict(at=at,receipt=d['id'],weeksLeft=left,available=ctx['allocation']['available'],
                                 forecast=ctx['information']['repeatProbability'],repeated=repeated,
                                 trainingFrequency=(1+sum(prior))/(2+len(prior))))
        eligible = [r for r in rows if r['available']>=2 and r['weeksLeft']>0]
        bins = [scores([r for r in eligible if min(3,int(4*r['forecast'])) == i]) for i in range(4)]
        out[p] = dict(censored=censored,all=scores(rows),eligible=scores(eligible),eligibleQuartileBins=bins,rows=rows)
    return out


def cases():
    a = signature(dict(version='8.0.0',candidates=[('a','7.2.1'),('b','8.0.0')]))
    same = signature(dict(version='9.0.1',candidates=[('b','10.0.0'),('a','8.9.0')]))
    changed = signature(dict(version='9.0.1',candidates=[('a','9.0.0'),('b','10.0.0')]))
    dates = {0:a,week:changed,2*week:same,3*week:()}
    assert outcome(dates,0,2,2*week) == 1 and outcome(dates,0,1,2*week) == 0
    assert outcome(dates,0,0,0) == 0 and outcome(dates,0,2,week) is None
