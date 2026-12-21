"""Recompute preregistered acceptance from the verified arm results."""
import json,sys,tarfile
from math import fsum
from load import load
from policy import HERE,native,check

def read(name):
    return json.loads((HERE/(name+'.json')).read_bytes())

def grade():
    data,spec,digest=load()
    with tarfile.open(HERE/'previous-sources.tar.gz') as tar:
        for name,h in read('previous-binding').items():
            assert native.sha(tar.extractfile(name).read())==h
    s=read('scores')
    assert s['inputs']==digest and s['protocol']==data['protocol']
    targets=['pooled','risk','frozen','masked','noRead']
    trials=read('sensitivity')['trials']
    assert len(trials)==16
    diff={}
    for k in spec['arms'][1:]:
        row={}
        for name in ('logicalNet','unpaid'):
            delta=[r['full'][name]-r[k][name] for r in trials]
            row[name]=fsum(delta)/16
            check(read('sensitivity')['pairs'][k][name]['mean'],row[name])
        diff[k]=row
    redrawn=all(diff[k][m]>1e-9 for k in targets for m in diff[k])
    primary=s['enough'] and s['strict'] and s['robust'] and redrawn
    gains=read('training-draws')['sources']
    assert [v['source'] for v in gains]==data['eligible']
    loo={str(v['source']):fsum(r['gains']['free']['mean'] for r in gains if r!=v)/(len(gains)-1) for v in gains}
    assert read('history')['promotion']==False
    assert not read('forks')['policyReturnIdentifiableFromLoggedProbabilities']
    for name,row in read('support')['estimates'].items():
        assert not row['fullPolicyIdentified']
        if row['unsupported']:assert row['ipsMeanDifference'] is None
    def delta(v,k):
        return {m:round(v['full'][m]-v[k][m],8) for m in ['hits','unpaidGoals','logicalNet','net']}
    return dict(enough=s['enough'],allControls=s['strict'],sourceRobustness=s['robust'],redrawn=redrawn,
        primary=primary,promotion=False,conditionalMeans=diff,
        differences={k:delta(s['pooled'],k) for k in spec['arms'][1:]},
        sources={i:{k:delta(v,k) for k in targets} for i,v in s['sources'].items()},
        exploratoryTrainingLeaveOneOut=loo)

if __name__=='__main__':
    result=grade()
    print({k:v for k,v in result.items() if type(v)==bool})
    if sys.argv[1:]==['--record']:
        with (HERE/'decision.json').open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read('decision'),result)
        for name,digest in read('binding').items():
            raw=(HERE.parents[3]/name).read_bytes()
            assert digest in {native.sha(raw),native.sha(raw.replace(b'\r\n',b'\n'))},name
