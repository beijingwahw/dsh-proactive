"""All preregistered gates, preserving zeroes and losses."""
from reference import load,read,check
from score import verify
from math import fsum

def grade():
    data,spec,digest=load()
    s=read('scores')
    assert s['inputs']==digest and s['protocol']==data['protocol'] and set(s['sources'])==set(map(str,data['eligible']))
    def metrics(row,k):
        return {m:round(row['active'][m]-row[k][m],9) for m in row[k]}
    arms=spec['arms'][1:]
    diffs={k:metrics(s['pooled'],k) for k in arms}
    sources={i:{k:metrics(x,k) for k in arms} for i,x in s['sources'].items()}
    v={i:r['free']['later'] for i,r in sources.items()}
    omission={i:fsum(y for j,y in v.items() if i!=j) for i in v}
    sens=read('sensitivity')
    assert len(sens['rows'])==64 and set(sens['deltas'])==set(arms)
    for k in arms:
        for m in ['hits','later','net']:
            values=[row['active'][m]-row[k][m] for row in sens['rows']]
            check(sens['deltas'][k][m],dict(mean=fsum(values)/64,wins=sum(x>0 for x in values),losses=sum(x<0 for x in values)))
    gates=dict(enough=len(sources)>=5,majority=sum(x>0 for x in v.values())*2>len(v),omissions=min(omission.values())>0)
    for k in arms:
        gates[k+'.later']=diffs[k]['later']>0
        if k in ['free','fair','frozen','masked']:
            for m in ['logical','net']:gates[k+'.'+m]=diffs[k][m]>0
            for m in ['later','net']:gates[k+'.redraw.'+m]=sens['deltas'][k][m]['mean']>0
    credit=read('credit')['summary']
    check(credit['suffix'],float(diffs['free']['logical']))
    check(credit['later']+credit['tailLater'],float(diffs['free']['later']))
    for row in read('support')['estimates'].values():
        assert (row['reason'] is None)==(row['ips'] is not None) and not row['fullPolicyIdentified']
    return dict(passed=all(gates.values()),promotion=False,gates=gates,contrasts=diffs,sources=sources,omissions=omission)

if __name__=='__main__':
    x=grade()
    print(x['gates'],x['omissions'])
    verify('decision',x)
