"""Offline acceptance for the paired configuration experiments.

Run from the repository root with Python 3.10+, Node 22 or 24 and installed
dependencies. No downloads, resampling or edits to the captured evidence.
"""
from pathlib import Path
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from hashlib import sha256

ROOT=Path(__file__).resolve().parents[1]
BASE=Path('benchmarks/proactive/evidence-upgrade')


def batch(n):
    return BASE/f'phase3-batch{n}'


def run(cwd,*args,expected=None,cohort='original'):
    command=[str(a) for a in args]
    print(' '.join(command),flush=True)
    p=subprocess.run(command,cwd=cwd,env={**os.environ,"PAIRED_REPLAY":cohort},check=True,text=True,stdout=subprocess.PIPE if expected else None)
    if expected:
        result=json.loads(p.stdout)
        archived=json.loads((cwd/expected).read_bytes())
        if 'node' in archived:
            # Only the running engine version is allowed to differ.
            assert result['node']==subprocess.check_output(['node','-p','process.version'],text=True).strip()
            archived['node']=result['node']
        assert result==archived,(result,archived)
        print(result,flush=True)


def check_information_value():
    """Partition whole-policy gain by time. This is not a mediation estimate."""
    for n,method,expected in [(137,'reserve',(124,5,21)),(138,'transfer',(101,3,6)),(139,'calibrated',(47,0,0))]:
        folder=ROOT/batch(n)
        scores=json.loads((folder/'scores.json').read_bytes())
        sim=json.loads((folder/'sensitivity.json').read_bytes())
        costs=json.loads((folder/'protocol.json').read_bytes())['costs']
        unit=costs['benefit']+costs['miss']
        a,b,m=(scores['pooled'][k] for k in (method,'noRead','masked'))
        paid=unpaid=labels=reads=0
        for row in scores['paths']:
            left,right,mask=(row['scores'][k]['path'][32:] for k in (method,'noRead','masked'))
            assert len(left)==len(right)==len(mask)==64
            for t,(x,y,z) in enumerate(zip(left,right,mask,strict=True)):
                assert x[1]==z[1]==int(t%4==row['phase']) and not y[1]
                if x[1]:
                    assert x==z
                    reads+=1
                    paid+=x[3]-y[3]
                else:
                    unpaid+=x[3]-y[3]
                    labels+=x[3]-z[3]
        assert reads==a['reads']==m['reads'] and b['reads']==0
        assert (paid,unpaid,labels)==expected
        assert paid+unpaid==a['hits']-b['hits'] and unpaid==a['unpaidGoals']-b['unpaidGoals']
        assert labels==a['hits']-m['hits']==a['unpaidGoals']-m['unpaidGoals']
        logical=unit*(paid+unpaid)-reads*costs['read']
        measured=logical-sum(costs[k]*(a[k]-b[k]) for k in ('cpuMs','wallMs'))
        assert abs(logical-(a['logicalNet']-b['logicalNet']))<1e-8
        assert abs(measured-(a['net']-b['net']))<1e-8
        assert abs(unit*labels-(a['logicalNet']-m['logicalNet']))<1e-8
        trials=sim['trials']
        assert len(trials)==64
        net=[unit*(r[method]['hits']-r['noRead']['hits'])-reads*costs['read'] for r in trials]
        later=[r[method]['unpaid']-r['noRead']['unpaid'] for r in trials]
        assert sum(later)/64==sim[method]['noRead']['mean']
        assert all(r[method]['hits']-r['masked']['hits']==r[method]['unpaid']-r['masked']['unpaid'] for r in trials)
        print(n,dict(paid=paid,unpaid=unpaid,labels=labels,logical=logical,metered=measured,
            meanLogical=sum(net)/64,positiveNet=sum(x>0 for x in net),
            meanUnpaid=sum(later)/64,positiveUnpaid=sum(x>0 for x in later)),flush=True)


def history(oldest=125):
    # A staged tree lets each scorer compare its own source bindings.
    tmp=ROOT/'.verifier-tmp'
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tmp) as d:
        stage=Path(d)
        for n in (142,141,139,138,137,136,135,134,133,132,131,130,129,128,127,126,125):
            for path in json.loads((ROOT/batch(n)/'binding.json').read_bytes()):
                dest=stage/path
                dest.resolve().relative_to(stage)
                dest.parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(ROOT/path,dest)
            shutil.copyfile(ROOT/batch(n)/'binding.json',stage/batch(n)/'binding.json')
        for n in (141,139,138,137,136,134,133,132,131,130,129,128,127,126,125):
            if n<oldest:break
            delta=ROOT/batch({134:136,139:141}.get(n,n+1))
            manifest=json.loads((delta/'previous-binding.json').read_bytes())
            with tarfile.open(delta/'previous-sources.tar.gz') as tar:
                for name,digest in manifest.items():
                    dest=stage/name
                    dest.resolve().relative_to(stage)
                    b=tar.extractfile(name).read()
                    assert sha256(b).hexdigest()==digest
                    dest.write_bytes(b)
            if n==134:run(stage,sys.executable,'-B',batch(135)/'verify.py')
            extra={141:['forks','support','integrate','diagnose'],139:['support','forks'],138:['support','pricing','groups'],137:['support','pricing'],136:['support','compare'],134:['support','followup','boundary','overflow'],125:['diagnose','frozen'],126:['disagreement','overlap'],127:[],128:['local'],129:['opportunities','support'],130:['support','increments'],131:['local'],132:['support','decompose'],133:['support','decompose','windows']}
            for task in ['verify','faults']+extra[n]:
                run(stage,sys.executable,'-B',batch(n)/(task+'.py'))


def robust():
    for task in ['score','faults','forks','history','support']:
        run(ROOT,sys.executable,'-B',batch(145)/(task+'.py'))
    for task in ['counter','sensitivity','training-draws']:
        run(ROOT,'node','--import','tsx',batch(145)/(task+'.mjs'))
    run(ROOT,sys.executable,'-B',batch(145)/'decision.py')
    run(ROOT,'node','--import','tsx','scripts/verify-file-horizon-calibration.mjs')
    for name in ['robust','risk','calibrated']:
        for task in ['restart','recover']:
            expected=batch(145)/(task+'.json') if name=='robust' else batch(142)/(name+'-'+task+'.json')
            run(ROOT,'node','--import','tsx',batch(142)/(task+'.mjs'),expected=expected,cohort=name)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    if sys.argv[1:] not in ([],['--robust']):raise SystemExit('expected no flags or --robust')
    robust()
    if sys.argv[1:]:raise SystemExit(0)
    for task in ['fit','verify','faults','support','contrast','stability','risk-score','verify-calibrated-risk']:
        run(ROOT,sys.executable,'-B',batch(142)/(task+'.py'))
    for task in ['audit','counter','crash','sensitivity','suffix','prefix','risk']:
        run(ROOT,'node','--import','tsx',batch(142)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(142)/'stale.mjs','--unexecuted')
    for task in ['counter','crash','sensitivity','suffix']:
        run(ROOT,'node','--import','tsx',batch(141)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(141)/'stale.mjs','--unexecuted')
    for task in ['corpus','fit','profile']:
        run(ROOT,sys.executable,'-B',batch(139)/(task+'.py'))
    for task in ['audit','counter','crash','closure','sensitivity']:
        run(ROOT,'node','--import','tsx',batch(139)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(139)/'stale.mjs','--unexecuted')
    for task in ['counter','replay','certify']:
        run(ROOT,'node','--import','tsx',batch(140)/(task+'.mjs'))
    for task in ['verify','faults']:
        run(ROOT,sys.executable,'-B',batch(140)/(task+'.py'))
    for task in ['corpus','fit_audit']:
        run(ROOT,sys.executable,'-B',batch(138)/(task+'.py'))
    for task in ['fit','counter','crash','closure','sensitivity','credit']:
        run(ROOT,'node','--import','tsx',batch(138)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(138)/'stale.mjs','--unexecuted')
    for task in ['counter','crash','closure','sensitivity']:
        run(ROOT,'node','--import','tsx',batch(137)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(137)/'stale.mjs','--unexecuted')
    for task in ['counter','crash','sensitivity','diagnose','offsets']:
        run(ROOT,'node','--import','tsx',batch(136)/(task+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(136)/'stale.mjs','--unexecuted')
    for task in ['counter','replay']:
        run(ROOT,'node','--import','tsx',batch(135)/(task+'.mjs'))
    history()
    check_information_value()
    for n in (125,126,127,128,129,130,131,132,133,134,136,137,138,139,141,142):
        folder=batch(n)
        for task in ['regression',{125:'journal',126:'overlap',127:'stale',128:'stale',129:'stale',130:'stale',131:'stale',132:'stale',133:'stale',134:'stale',136:'stale',137:'stale',138:'stale',139:'stale',141:'stale',142:'stale'}[n]]:
            run(ROOT,'node','--import','tsx',folder/(task+'.mjs'))
        for task in ['restart','recover']:
            run(ROOT,'node','--import','tsx',folder/(task+'.mjs'),expected=folder/(task+'.json'))
    run(ROOT,'node','--import','tsx',batch(134)/'stale.mjs','--unexecuted')
    for name in ['counter','crash','codec']:
        run(ROOT,'node','--import','tsx',batch(134)/(name+'.mjs'))
    run(ROOT,'node',batch(134)/'sensitivity.mjs')
    run(ROOT,'node','--import','tsx',batch(133)/'stale.mjs','--unexecuted')
    for name in ['counter','crash']:
        run(ROOT,'node','--import','tsx',batch(133)/(name+'.mjs'))
    for name in ['sensitivity','credit','marginal','horizon']:
        run(ROOT,'node',batch(133)/(name+'.mjs'))
    run(ROOT,'node','--import','tsx',batch(132)/'stale.mjs','--unexecuted')
    for name in ['counter','crash','mechanism']:
        run(ROOT,'node','--import','tsx',batch(132)/(name+'.mjs'))
    run(ROOT,'node',batch(132)/'sensitivity.mjs')
    run(ROOT,'node',batch(132)/'cross.mjs')
    run(ROOT,'node','--import','tsx',batch(131)/'stale.mjs','--unexecuted')
    run(ROOT,'node','--import','tsx',batch(131)/'counter.mjs')
    run(ROOT,'node','--import','tsx',batch(131)/'crash.mjs')
    run(ROOT,'node',batch(131)/'sensitivity.mjs')
    run(ROOT,'node',batch(131)/'offsets.mjs')
    run(ROOT,'node',batch(131)/'matched.mjs')
    run(ROOT,'node','--import','tsx',batch(130)/'crash.mjs')
    run(ROOT,'node','--import','tsx',batch(130)/'audit.mjs')
    run(ROOT,'node',batch(130)/'sensitivity.mjs')
    run(ROOT,'node',batch(130)/'delay.mjs')
    run(ROOT,'node','--import','tsx',batch(130)/'mechanism.mjs')
    run(ROOT,'node','--import','tsx',batch(129)/'crash.mjs')
    run(ROOT,'node','--import','tsx',batch(129)/'mechanism.mjs')
    run(ROOT,'node','--import','tsx',batch(129)/'mechanism.mjs','--delayed')
    run(ROOT,'node',batch(129)/'sensitivity.mjs')
    run(ROOT,'node',batch(129)/'late-replay.mjs')
    for task in ['sensitivity','delay']:
        run(ROOT,'node',batch(128)/(task+'.mjs'))
    for task in ['sensitivity','factorial']:
        run(ROOT,'node',batch(127)/(task+'.mjs'))
    print('Verified paired file histories, current recovery and conditional replay.')
