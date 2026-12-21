"""Only read after the independent score and complete tape replay pass."""
from math import fsum
from reference import read,load,check
from score import verify

def grade():
    data,spec,digest=load()
    s=read('scores')
    assert s['inputs']==digest and s['protocol']==data['protocol']
    assert set(s['sources'])==set(map(str,data['eligible']))
    def diff(x,k='free',m='logicalNet'):
        return round(x['full'][m]-x[k][m],9)
    pooled=s['pooled']
    contrasts={k:{m:diff(pooled,k,m) for m in ('hits','logicalNet','jointLogLoss','conditionalHits','reads')}
        for k in spec['arms'] if k!='full'}
    delta={k:diff(x) for k,x in s['sources'].items()}
    omission={k:round(fsum(z for j,z in delta.items() if j!=k),8) for k in delta}
    sensitivity=read('sensitivity')
    assert len(sensitivity['rows'])==64
    for arm,stats in sensitivity['deltas'].items():
        check(stats['mean'],fsum(diff(x,arm,'net') for x in sensitivity['rows'])/64)
    gates=dict(enough=len(delta)>=5,hits=diff(pooled,'free','hits')>0,logical=diff(pooled)>0,
        metered=diff(pooled,'free','net')>0,majority=sum(v>0 for v in delta.values())*2>len(delta),
        omissions=len(delta)>1 and min(omission.values())>0,
        controls=all(diff(pooled,k)>0 for k in ('frozen','static','reset','shuffle','stationary','fixed')),
        redrawn=all(sensitivity['deltas'][k]['mean']>0 for k in ('free','frozen')))
    credit=read('credit')
    check(credit['paid']['suffix'],float(diff(pooled)))
    assert credit['paid']['n']==pooled['full']['reads']
    for name,x in read('support')['estimates'].items():
        if x['unsupported']:assert x['ipsMeanDifference'] is None
        assert not x['fullPolicyIdentified']
    reversal=[]
    for c,r in zip(data['cases'],s['series'],strict=True):
        def contrast(v):return sum(int(a<=1000)-int(b<=1000) for a,b in v)
        train=contrast(c['values'][:32])
        test=contrast(c['values'][32:])
        reversal.append(dict(source=r['source'],key=c['key'],train=train,test=test,reversed=train*test<0,
            freeVsFrozen=round(r['scores']['free']['logicalNet']-r['scores']['frozen']['logicalNet'],8),
            fullVsFree=round(diff(r['scores']),8)))
    return dict(gates=gates,passed=all(gates.values()),promotion=False,differences=contrasts,
        meteredDifference=diff(pooled,'free','net'),sources=delta,omissions=omission,shift=reversal)

if __name__=='__main__':
    result=grade()
    print(result['gates'],result['sources'])
    verify('decision',result)
