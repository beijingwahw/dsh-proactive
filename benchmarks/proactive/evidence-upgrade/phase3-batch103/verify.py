"""Regrade frozen executions, interventions, support bounds and both native runtimes."""
import gzip
import json
import runpy
import subprocess
import sys
from grade_study import base, evaluate, here, plan
import interventions


def support(root):
    log = runpy.run_path(str(here.parent/'phase3-batch101/log-support.py'))
    return log['evaluate'](root,arm='posterior',behavior='delivery-lag',target='delivery-lag-info',
                           target_plan=lambda w,rows,past:plan(w,rows,past,'delivery-lag-info'))


def gate(metrics,credits):
    gains = metrics['comparison']
    each = all(v['heldoutVsFrozen'] > 0 and v['heldoutVsPublic'] > 0 and v['heldoutVsSkip'] > 0 and
               min(v['lifetimeVsPublic'],v['lifetimeVsSkip'],v['lifetimeVsScope']) >= 0 for v in gains.values())
    paid = any(e['complete'] and e['bonusInduced'] and e['contentGain'] > 0 for p in credits.values() for e in p['events'])
    return dict(eachPrimaryStream=each,beatsPosteriorTotal=sum(v['heldoutVsPosterior'] for v in gains.values()) > 0,
                futureContentHelpsOnInducedPurchase=paid)


def check_or_record(name, value, record):
    path = here/name
    if record and not path.exists():
        raw = (json.dumps(value,ensure_ascii=False,indent=None if name.endswith('.gz') else 2)+'\n').encode()
        path.write_bytes(gzip.compress(raw,mtime=0) if name.endswith('.gz') else raw)
    raw = path.read_bytes()
    assert json.loads(gzip.decompress(raw) if name.endswith('.gz') else raw) == value, name


def measure(record=False):
    scores, logs, changes, cross = {},{},{},{}
    split_diagnosis, recurrence_scores, training_credit = {},{},{}
    diagnose = runpy.run_path(str(here/'split-diagnosis.py'))['evaluate']
    training = runpy.run_path(str(here/'training-credit.py'))['evaluate']
    import recurrence
    import ceiling
    ceilings = {}
    recurrence.cases()
    for panel in ('primary','development'):
        root = here/panel
        scores[panel],changes[panel],signatures = evaluate(root,panel)
        logs[panel] = support(root)
        ceilings[panel] = ceiling.evaluate(root,panel,scores[panel])
        split_diagnosis[panel] = diagnose(root,panel,scores[panel])
        recurrence_scores[panel] = recurrence.evaluate(root,panel)
        training_credit[panel] = training(root,panel)
        credit = interventions.evaluate(root,panel)
        check_or_record(panel+'-credit.json.gz',credit,record)
        for p,metrics in scores[panel]['scores']['active'].items():
            training_events = training_credit[panel][p]
            assert len(training_events) == metrics['training']['reads']
            assert all(e['paths']['visible']['evaluationNet'] == metrics['evaluation']['net'] for e in training_events)
            events = credit[p]['events']
            assert len(events) == metrics['evaluation']['reads']
            assert {e['receipt'] for e in events if e['bonusInduced']} == {
                e['receipt'] for e in changes[panel][p] if e['different'] and e['action'] != base.skip}
            identified = logs[panel]['streams'][p]
            lo,hi = identified['realizedEvaluationBounds']
            assert lo <= metrics['evaluation']['net'] <= hi
            if identified['terminalWeight'] == 1:
                assert identified['exactLoggedEvaluationNet'] == metrics['evaluation']['net']
        if panel == 'primary':
            gates = gate(scores[panel],credit)
            _,_,other = evaluate(here/'node22',panel)
            assert signatures == other
            cross = {a:{p:len(v) for p,v in group.items()} for a,group in signatures.items()}
    check_or_record('results.json',dict(reports=scores,gates=gates,promote=all(gates.values())),record)
    check_or_record('log-support.json',logs,record)
    check_or_record('matched-decisions.json.gz',changes,record)
    check_or_record('cross-version.json',cross,record)
    check_or_record('ceiling.json.gz',ceilings,record)
    check_or_record('split-diagnosis.json.gz',split_diagnosis,record)
    check_or_record('recurrence.json.gz',recurrence_scores,record)
    check_or_record('training-credit.json.gz',training_credit,record)
    probes = runpy.run_path(str(here/'skipped-probe.py'))['evaluate'](here/'primary')
    check_or_record('skipped-probe.json.gz',probes,record)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    if sys.argv[1:] not in ([],['--record']):
        raise ValueError('usage: verify.py [--record]')
    record = bool(sys.argv[1:])
    if not record:
        for name,digest in json.loads((here/'binding.json').read_bytes()).items():
            assert base.sha((here.parents[3]/name).read_bytes()) == digest,name
    corpus = runpy.run_path(str(here/'archive.py'))
    assert corpus['common']['audit'](False,here,corpus['study']) == 1349
    subprocess.run(['node','--import','tsx','scripts/verify-release-lag.mjs'],cwd=here.parents[3],check=True)
    measure(record)
    runpy.run_path(str(here/'grade-cases.py'))['exercise']()
    print('passed original forecasts, budget commitments, separate source identities, delayed interventions, log bounds and native restart')
