"""Offline acceptance for the preregistered consumer-major review study."""
import gzip
import json
import runpy
import subprocess
from diagnostics import cross_version, opportunities, support
from score import base, evaluate, here


def saved(name):
    raw = (here/name).read_bytes()
    return json.loads(gzip.decompress(raw) if name.endswith('.gz') else raw)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('assertions must be enabled')
    repo = here.parents[3]
    for name, digest in saved('binding.json').items():
        assert base.sha((repo/name).read_bytes()) == digest, name
    corpus = runpy.run_path(str(here/'corpus.py'))
    assert corpus['common']['audit'](False, here, corpus['study']) == 1505
    subprocess.run(['node', '--import', 'tsx', 'scripts/verify-release-review-scope.mjs'], cwd=repo, check=True)
    credit = runpy.run_path(str(here/'credit.py'))['evaluate']
    reports = {}
    traces = {}
    interventions = {}
    logs = {}
    oracle = {}
    for panel in ('primary', 'development'):
        root = here/panel
        reports[panel], events, _ = evaluate(root, panel)
        traces[panel] = events['rotation-scope']
        interventions[panel] = credit(root, panel)
        logs[panel] = support(root)
        oracle[panel] = opportunities(root, panel)
    assert saved('results.json') == dict(reports=reports, promote=reports['primary']['passesGates'])
    assert saved('local-decisions.json.gz') == traces
    assert saved('credit.json.gz') == interventions
    assert saved('log-support.json') == logs
    assert saved('opportunities.json') == oracle
    public = runpy.run_path(str(here/'public-rule.py'))
    public['cases']()
    assert saved('public-rule.json') == {panel: public['evaluate'](here/panel, panel) for panel in reports}
    assert saved('cross-version.json') == cross_version(here/'primary', here/'node22')
    runpy.run_path(str(here/'grade-cases.py'))['exercise']()
    print('passed independent receipts, paid bytes, attribution, timing, support, opportunity census and cross-runtime trajectories')
