"""Offline acceptance of fixed physical runs and full-horizon discovery interventions."""
import gzip
import json
import runpy
import subprocess
import sys
from study import base,corpus_for,evaluate,here,plan,previous,receipts
import branches
import diagnose
import preflight


def check(name,value,record):
    path = here/name
    if record and not path.exists():
        raw = (json.dumps(value,indent=None if name.endswith('.gz') else 2)+'\n').encode()
        path.write_bytes(gzip.compress(raw,mtime=0) if name.endswith('.gz') else raw)
    raw = path.read_bytes()
    assert json.loads(gzip.decompress(raw) if name.endswith('.gz') else raw) == value,name


def measure(record,external=False):
    reports,credit,logs,ceiling,coverage,cold = {},{},{},{},{},{}
    verdict_only = {}
    range_control = {}
    for panel in (('replication',) if external else ('primary','development')):
        root = here/panel
        reports[panel],events,signatures = evaluate(root,panel)
        if panel == 'primary':
            _,_,alternate = evaluate(here/'node22',panel)
            assert signatures == alternate
            check('cross-version.json',{a:{p:len(v) for p,v in group.items()} for a,group in signatures.items()},record)
        credit[panel] = branches.evaluate(root,panel)
        verdict_only[panel] = branches.evaluate(root,panel,verdict_only=True)
        for p,purchases in credit[panel].items():
            for original,masked in zip(purchases,verdict_only[panel][p],strict=True):
                assert original['receipt'] == masked['receipt']
                masked['futureGainFromDeclaration'] = original['paths']['visible']['future']-masked['future']
        log = runpy.run_path(str(here.parent/'phase3-batch101/log-support.py'))['evaluate']
        logs[panel] = log(root,arm='lag-probe',behavior='delivery-lag-probe',target='delivery-pin-probe',
            target_plan=lambda w,rows,past:plan(w,rows,past,'delivery-pin-probe'))
        corpus = corpus_for(panel)
        from study import old
        range_control[panel] = base.audit(root,corpus,'range',mode='delivery-major',planner=old.scoped.plan,
                                         decision_check=old.scoped.check_scope)[0]
        ceiling[panel] = runpy.run_path(str(previous/'ceiling.py'))['calculate'](corpus,receipts(root,'pin-probe'),reports[panel])
        cold[panel] = preflight.evaluate(corpus['streams'],base.split)
        coverage[panel] = diagnose.evaluate(root,panel)
        for p,rows in events.items():
            assert [r['receipt'] for r in rows] == [e['receipt'] for e in credit[panel][p]]
            assert len(rows) <= cold[panel][p]['maxDiscoveries']
            assert not (set(cold[panel][p]['unreachableFromEmpty']) & {r['consumer'] for r in coverage[panel][p]['paidEvidence']})
            identifiable = logs[panel]['streams'][p]
            actual = reports[panel]['scores']['pin-probe'][p]['evaluation']['net']
            low,high = identifiable['realizedEvaluationBounds']
            assert low <= actual <= high and (identifiable['terminalWeight'] != 1 or actual == identifiable['exactLoggedEvaluationNet'])
    target_panel = 'replication' if external else 'primary'
    prefix = 'replication/' if external else ''
    comparisons = list(reports[target_panel]['comparison'].values())
    gates = dict(positiveAggregate=all(sum(r[k] for r in comparisons)>0 for k in ('skillGain','discoveryGain')),
        nonnegativeByStream=all(min(r[k] for k in ('skillGain','discoveryGain','lifetimeSkill','lifetimeDiscovery','lifetimeVsSkip','lifetimeVsMismatch'))>=0 for r in comparisons),
        profitableFutureEvidence=any(e['contentGain']>0 and e['netVsWait']>0 for events in credit[target_panel].values() for e in events))
    flag = 'passesExternalCriteria' if external else 'promote'
    check(prefix+'results.json',dict(reports=reports,gates=gates,**{flag:all(gates.values())}),record)
    check(prefix+'range-control.json',range_control,record)
    for name,val in [('branches.json.gz',credit),('verdict-only.json.gz',verdict_only),('preflight.json',cold),('coverage.json',coverage),('log-support.json',logs),('ceiling.json.gz',ceiling)]:
        check(prefix+name,val,record)


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):
        raise RuntimeError('usage: python -B verify.py [--record], with assertions enabled')
    record = bool(sys.argv[1:])
    if not record:
        for name,digest in json.loads((here/'binding.json').read_bytes()).items():
            assert base.sha((here.parents[3]/name).read_bytes())==digest,name
    archive = runpy.run_path(str(here/'archive.py'))
    assert archive['common']['audit'](False,here,archive['study']) == 821
    preflight.cases()
    subprocess.run(['node','--import','tsx','scripts/verify-release-self-pin.mjs'],cwd=here.parents[3],check=True)
    measure(record)
    panels = ['primary','development']
    if runpy.run_path(str(here/'replicate.py'))['audit']():
        measure(record,external=True)
        panels.append('replication')
    temporal = runpy.run_path(str(here/'timestamp-diagnosis.py'))
    temporal['cases']()
    check('timestamp-diagnosis.json.gz',{p:temporal['evaluate'](p) for p in panels},record)
    runpy.run_path(str(here/'grade-cases.py'))['exercise']()
    print('passed source-scoped forecasts, paid branches, opportunity bounds, process restart and archived outcomes')
