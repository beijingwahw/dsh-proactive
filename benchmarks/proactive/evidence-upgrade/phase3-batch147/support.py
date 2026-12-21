"""OPE uses observed actions, their original probabilities and returns only.
No file or counterfactual label is supplied to audit()."""
from math import fsum,isfinite
from score import verify
from reference import read

def audit(rows,action):
    weights=[]
    bounds=[]
    missing=0
    n=len(rows)
    if not n:raise ValueError('empty log')
    for row in rows:
        p=row['probabilities']
        if type(p)!=dict or set(p)!={'stop','observe'} or any(type(v) not in (float,int) or
            not isfinite(v) or not 0<=v<=1 for v in p.values()) or fsum(p.values())!=1:
            raise ValueError('missing or invalid behavior law')
        j=row['action']
        if j not in p or p[j]!=1:raise ValueError('expected deterministic original decision')
        v=row['observed']
        cost=.4*int(j=='observe')
        if not -8.8-cost-1e-9<=v<=33.2-cost+1e-9:raise ValueError('invalid return')
        target=j if action=='self' else action
        price=.4*int(target=='observe')
        missing+=int(p[target]==0)
        weights.append(int(target==j)/p[j])
        bounds.append([0.,0.] if j==target else [-8.8-price-v,33.2-price-v])
    s=fsum(weights)
    ss=fsum(x*x for x in weights)
    ess=s*s/ss if ss else 0.
    reason='uncovered action' if missing else 'low overlap' if ess<30 or max(weights)>16 else None
    return dict(n=n,unsupported=missing,reason=reason,weightSum=s,sumSquares=ss,maxWeight=max(weights),ess=ess,
        ipsMeanDifference=None if reason else fsum((w-1)*row['observed'] for w,row in zip(weights,rows))/n,
        bounds=[fsum(q[i] for q in bounds)/n for i in (0,1)],fullPolicyIdentified=False)

def grade():
    rows=[]
    for s in read('credit')['series']:
        for r in s['events']:
            ctx=r['context']
            rows.append(dict(key=s['key'],i=r['i'],decision=ctx['decision'],
                probabilities=ctx['offer']['probabilities'],action='observe' if r['paid'] else 'stop',observed=r['observed']))
    # Full immutable context is retained in credit.series by (key,i,decision).
    return dict(unit='target minus behavior per four-window block, given behavior history',
        estimates={m:audit(rows,m) for m in ['self','stop','observe']},rows=rows)

if __name__=='__main__':
    result=grade()
    print(result['estimates'])
    verify('support',result)
