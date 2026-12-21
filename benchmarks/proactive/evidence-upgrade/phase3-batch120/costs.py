"""Report the paid development run as well as the frozen task experiment."""
from verify import HERE,protocol,score,check
from collections import Counter
import gzip,json,sys

def evaluate():
    spec=protocol()
    development=Counter()
    for c in json.loads((HERE/'archive.json').read_bytes())['cases']:
        log=json.load(gzip.open(HERE/'training'/(c['key']+'-lottery.json.gz')))
        phases=score(spec,c,'lottery',log,archive=True)
        for phase in ('train','eval'):
            for k in ['actions','reads','hits','credits','cpuMs','wallMs','net','logicalNet']:
                development[k]+=phases[phase][k]
    assert development['actions']==4320 and development['reads']==168
    replay=json.loads((HERE/'scores.json').read_bytes())
    matched={}
    for a in spec['controls']+[spec['candidate']]:
        total=Counter()
        for path in replay['paths']:
            for phase in ('train','eval'):
                for k in ['actions','reads','hits','credits','cpuMs','wallMs','net','logicalNet']:
                    total[k]+=path['arms'][a][phase][k]
        assert total['actions']==720
        matched[a]=total
    return dict(sharedDevelopment=development,allWindowsByArm=matched,
        unit='work-credit; raw CPU and wall observations in ms',
        scope='Run meters include materialization of decisions, execution, settlement and in-run restarts. Excludes offline compilation, post-run archival, independent grading and final recovery.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    d=evaluate()
    p=HERE/'costs.json'
    if sys.argv[1:]==['--record']:
        with p.open('x') as f:json.dump(d,f,indent=2)
    else:assert json.loads(p.read_bytes())==d
    print(d['sharedDevelopment'])
