"""One decision per block under observed histories. No counterfactual labels."""
from math import fsum,isfinite
import json
from score import verify
from reference import read

def audit(rows,action):
    if action not in ('self','greedy','stop','observe'):raise ValueError('unknown target')
    weights=[]
    bounds=[]
    missing=0
    seen=set()
    n=len(rows)
    if not n:raise ValueError('empty log')
    for row in rows:
        key=row['decision']
        if not key or key in seen:raise ValueError('missing or duplicate decision')
        seen.add(key)
        p=row.get('probabilities')
        if type(p)!=dict or set(p)!={'stop','observe'} or any(type(v) not in (float,int) or
            not isfinite(v) or not 0<=v<=1 for v in p.values()) or fsum(p.values())!=1:
            raise ValueError('missing or invalid behavior law')
        j=row['action']
        if j not in p or not p[j]:raise ValueError('unsupported logged action')
        v=row['observed']
        cost=.4*int(j=='observe')
        if type(v) not in (int,float) or not -8.8-cost-1e-9<=v<=33.2-cost+1e-9:
            raise ValueError('invalid return')
        if type(row['greedy'])!=bool:raise ValueError('missing target decision')
        target=('observe' if row['greedy'] else 'stop') if action=='greedy' else action
        target=j if action=='self' else target
        price=.4*int(target=='observe')
        missing+=int(p[target]==0)
        weights.append(1. if action=='self' else int(target==j)/p[j])
        bounds.append([0.,0.] if j==target else [-8.8-price-v,33.2-price-v])
    s=fsum(weights)
    ss=fsum(x*x for x in weights)
    ess=s*s/ss if ss else 0.
    reason='uncovered action' if missing else 'low overlap' if ess<30 or max(weights)>8 else None
    return dict(n=n,unsupported=missing,reason=reason,weightSum=s,sumSquares=ss,maxWeight=max(weights),ess=ess,
        ipsMeanDifference=None if reason else fsum((w-1)*row['observed'] for w,row in zip(weights,rows))/n,
        fixedFileBounds=[fsum(q[i] for q in bounds)/n for i in (0,1)],fullPolicyIdentified=False)

def grade():
    rows=[]
    for s in read('credit')['series']:
        for r in s['events']:
            ctx=r['context']
            q=json.loads(ctx['intent'])['feedback']['quote']
            assert q==ctx['offer'] and r['paid']==q['read']
            p=q['probabilities']
            assert (q['draw']<q['grid']*p['observe'])==q['read']
            rows.append(dict(key=s['key'],i=r['i'],decision=ctx['decision'],greedy=q['greedy'],
                probabilities=p,action='observe' if r['paid'] else 'stop',observed=r['observed']))
    # Full immutable context in credit.series by (key,i,decision).
    return dict(unit='target minus behavior per four tasks, conditioned on behavior history',
        estimates={m:audit(rows,m) for m in ['self','stop','observe','greedy']},rows=rows)

if __name__=='__main__':
    result=grade()
    print(result['estimates'])
    verify('support',result)
