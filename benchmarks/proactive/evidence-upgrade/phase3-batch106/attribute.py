"""Matched-draw diagnostic on the fixed files only. This is not an OPE estimator."""
from collections import Counter
import gzip
import json
import sys
from verify import HERE, score


def run(stress):
    folder = HERE/('stress-traces' if stress else 'traces')
    spec = json.loads((HERE/('stress.json' if stress else 'protocol.json')).read_bytes())
    paths = []
    for case in spec['cases']:
        runs, scores = {}, {}
        for arm in ('switch-reserve','greedy','no-query'):
            with gzip.open(folder/(case['key']+'-'+arm+'.json.gz')) as f:
                trace = json.load(f)
            scores[arm] = score(spec, case, arm, trace)['eval']
            runs[arm] = trace['state']['records']
        for arm in ('switch-reserve','greedy'):
            summary = Counter(reads=0, changed=0, rescued=0, neutral=0, harmed=0, laterWins=0, laterLosses=0)
            previous_read = False
            for i,(row,base) in enumerate(zip(runs[arm],runs['no-query'])):
                truth = row['verdict']['accepted']
                assert row['observation']['files'] == base['observation']['files']
                assert truth == base['verdict']['accepted']
                # At the treated history, remove only the current inspection.
                # Use the FINAL draw, not the provisional prior action.
                cut = row['priorDecision']['context']['actionDistribution']['thresholds']['s0']
                shadow = 's0' if case['draws'][i][1] < cut else 's1'
                actual = row['decision']['chosenModel']
                untreated = base['decision']['chosenModel']
                paid = row['information']['attempts']
                if not previous_read:
                    assert row['priorDecision']['predictions'] == base['priorDecision']['predictions']
                    assert shadow == untreated
                assert paid or shadow == actual
                if i < spec['train']:
                    assert not paid
                    continue
                summary['reads'] += paid
                if actual != shadow:
                    summary['changed'] += 1
                    change = int(truth[actual]) - int(truth[shadow])
                    summary[{1:'rescued', 0:'neutral', -1:'harmed'}[change]] += 1
                if truth[shadow] != truth[untreated]:
                    assert previous_read
                    summary['laterWins' if truth[shadow] else 'laterLosses'] += 1
                previous_read |= bool(paid)
            immediate = 10.5*(summary['rescued']-summary['harmed']) - .4*summary['reads']
            later = 10.5*(summary['laterWins']-summary['laterLosses'])
            measured = scores[arm]['net']-scores['no-query']['net']
            assert abs(immediate + later - (scores[arm]['logicalNet']-scores['no-query']['logicalNet'])) < 1e-9
            summary.update(immediate=immediate, later=later, timing=measured-immediate-later, net=measured)
            paths.append(dict(key=case['key'], family=case['family'], arm=arm, delta=summary))
    totals = {}
    for arm in ('switch-reserve','greedy'):
        total = Counter()
        for path in paths:
            if path['arm'] == arm:
                total.update(path['delta'])
        totals[arm] = {k: round(v,8) for k,v in total.items()}
    return dict(relativeTo='no-query', totals=totals, paths=paths)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    report = dict(primary=run(False), stress=run(True))
    dest = HERE/'attribution.json'
    if sys.argv[1:] == ['--record']:
        with dest.open('x', encoding='utf8') as handle:
            json.dump(report, handle, indent=2)
    else:
        assert len(sys.argv) == 1 and report == json.loads(dest.read_bytes())
    for suite, result in report.items():
        print(suite, result['totals'])
