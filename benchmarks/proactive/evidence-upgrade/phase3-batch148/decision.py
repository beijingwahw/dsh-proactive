"""Apply all registered criteria. One independent unit per source, never per tape."""
from math import fsum
from score import verify
from reference import read,load,check

def grade():
    data,spec,digest=load()
    s=read('scores')
    assert s['inputs']==digest and s['protocol']==data['protocol']
    assert set(s['sources'])==set(map(str,data['eligible']))
    def diff(x,k,m='logicalNet'):
        return round(x['trial'][m]-x[k][m],9)
    p=s['pooled']
    controls=spec['native'][1:]
    assert controls==['free','keep','expire']
    metrics=['hits','logicalNet','jointLogLoss','brier','reads']
    contrasts={k:{m:diff(p,k,m) for m in (metrics+['net'] if k in controls else metrics)}
               for k in spec['arms'][1:]}
    sources={k:{i:diff(r,k) for i,r in s['sources'].items()} for k in contrasts}
    omissions={k:{i:round(fsum(v for j,v in r.items() if j!=i),8) for i in r}
               for k,r in sources.items()}
    sensitivity=read('sensitivity')
    assert len(sensitivity['rows'])==64 and sensitivity['deltas'].keys()==contrasts.keys()
    for arm,stats in sensitivity['deltas'].items():
        check(stats['mean'],fsum(diff(x,arm,'net') for x in sensitivity['rows'])/64)
    gates={'enough':len(s['sources'])>=5}
    for k in controls:
        for m in ('hits','logicalNet','net'):gates[k+'.'+m]=diff(p,k,m)>0
        gates[k+'.majority']=sum(v>0 for v in sources[k].values())*2>len(sources[k])
        gates[k+'.omissions']=min(omissions[k].values())>0
    for k in ('frozen','static','reset','shuffle'):gates[k+'.logicalNet']=diff(p,k)>0
    for k in controls+['frozen']:gates[k+'.redraw']=sensitivity['deltas'][k]['mean']>0
    credit=read('credit')
    assert credit['paid']['n']==p['trial']['reads']
    check(float(credit['paid']['suffix']),float(diff(p,'free')))
    for x in read('support')['estimates'].values():
        assert (x['reason'] is None)==(x['ipsMeanDifference'] is not None)
        assert not x['fullPolicyIdentified']
    return dict(gates=gates,passed=all(gates.values()),promotion=False,differences=contrasts,
                sources=sources,omissions=omissions)

if __name__=='__main__':
    result=grade()
    print(result['gates'],result['sources']['free'])
    verify('decision',result)
