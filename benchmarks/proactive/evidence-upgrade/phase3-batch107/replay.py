"""Compare exact non-timing semantics and remeasure the optimized policy separately."""
import gzip
import json
import sys
import tarfile
from verify import HERE, aggregate, load_cases, score, match, sha


def signature(record):
    p, q, a = record['priorDecision'], record['information']['decision'], record['decision']
    keys = ['candidates','policyVersion','predictions','behaviorProbabilities','chosenModel','at','budget']
    return [[d[k] for k in keys] for d in (p,q,a)] + [
        p['context']['conditionalEvidence'], p['context']['windowForecast'],
        q['context']['predictedGain'], q['context'].get('futureLabel'),
        a['context']['actionDistribution'], a['context']['observedRevision'],
        record['operationId'],record['verdict'],record['observation']['files']]


def verify():
    with tarfile.open(HERE/'study-sources.tar.gz') as source:
        for name,digest in json.loads((HERE/'study-binding.json').read_bytes()).items():
            assert sha(source.extractfile(name).read()) == digest
    spec,cases,_ = load_cases()
    arms = ['future-label','masked','forced','forced-masked','no-query']
    rows,original = {a:[] for a in arms},{a:[] for a in arms}
    comparisons = []
    for case in cases:
        runs, split = {}, {}
        for arm in arms:
            filename = case['key']+'-'+arm+'.json.gz'
            with gzip.open(HERE/'traces'/filename) as f:
                slow = json.load(f)
            with gzip.open(HERE/'projection-replay'/filename) as f:
                fast = json.load(f)
            original[arm].append(score(spec,case,arm,slow))
            split[arm] = score(spec,case,arm,fast)
            rows[arm].append(split[arm])
            assert slow['node'] == fast['node'] and slow['state']['config']==fast['state']['config']
            for a,b in zip(slow['state']['records'],fast['state']['records']):
                assert signature(a) == signature(b), (case['key'],arm,a['task']['id'])
            for trace in (slow,fast):
                # UUIDs change across runs. Validate every association before
                # comparing the window model by stable business operation.
                windows = trace['state']['learner']['world']['scopeWindows']['records']
                assert len(windows) == len(trace['state']['records'])
                for w,record in zip(windows,trace['state']['records']):
                    assert w['id'] == record['priorDecision']['id']+'/window'
                    w['id'] = record['operationId']
            for key in ('conditionalMemory','world'):
                assert slow['state']['learner'][key]==fast['state']['learner'][key]
            assert slow['state']['learner']['plasticity']['learner']==fast['state']['learner']['plasticity']['learner']
            runs[arm] = fast
        comparisons.append(dict(key=case['key'],cohort=case['cohort'],
            value=match(runs,split,'future-label','masked'),forced=match(runs,split,'forced','forced-masked')))
    assert len(list((HERE/'projection-replay').glob('*'))) == len(cases)*len(arms)
    metrics = {arm:{'reference':aggregate(original[arm],'eval'),'optimized':aggregate(rows[arm],'eval')} for arm in arms}
    return dict(classification='same Node version, fixed actions, separate timing runs, no population claim',
                matchingWindows=len(cases)*len(arms)*24,metrics=metrics,comparisons=comparisons)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    report = verify()
    target = HERE/'replay.json'
    if sys.argv[1:] == ['--record']:
        with target.open('x',encoding='utf8') as f:
            json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(target.read_bytes()) == report
    print(report['matchingWindows'], 'matching windows')
    print(report['metrics']['future-label'])
