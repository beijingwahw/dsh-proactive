"""Regrade every frozen decision and rerun the TypeScript interventions."""
import json
import runpy
import subprocess
from grade import here,evaluate,sha
from corpus import audit
from compare import compare


def saved(name):
    return json.loads((here/name).read_bytes())


if __name__=='__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    repo=here.parents[3]
    for name,digest in saved('binding.json').items():
        assert sha((repo/name).read_bytes())==digest,name
    assert audit()==402
    subprocess.run(['node','--import','tsx','scripts/verify-release-delivery.mjs'],cwd=repo,check=True)
    reports={p:evaluate(here/p,p)[0] for p in ('primary','development')}
    assert saved('results.json')==dict(reports=reports,promote=reports['primary']['passesGates'])
    for name in ('credit','learning-diagnosis'):
        assert runpy.run_path(str(here/(name+'.py')))['evaluate'](here)==saved(name+'.json')
    support=runpy.run_path(str(here/'log-support.py'))['evaluate']
    assert {p:support(here/p) for p in reports}==saved('log-support.json')
    assert compare(here/'primary',here/'node22')==saved('cross-version.json')
    runpy.run_path(str(here/'grade-cases.py'))['exercise']()
    print('passed original stage probabilities, matched-budget returns, closed-loop interventions, restart and off-policy limits')
