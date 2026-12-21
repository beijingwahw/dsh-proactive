"""Logged four-window returns only. Keep the receipt and original model
state by immutable series + window reference. No hidden branch argument."""
import json
from math import fsum,isfinite
from collections import defaultdict
from reference import read,check
from score import verify

def target(a,k):
    if k=='self':return a['probabilities']
    if k=='free':return [1.,0.,0.]
    p=a['probabilities'][0]
    if k=='fair':return [p,(1-p)/2,(1-p)/2]
    if k=='reverse':return [p,a['probabilities'][2],a['probabilities'][1]]
    if k=='best':
        if a['plan']['gain']<=1e-10:return [1.,0.,0.]
        return [0.,float(a['plan']['best']==0),float(a['plan']['best']==1)]
    raise ValueError('unsupported target')

def audit(rows,k):
    seen=set()
    group=defaultdict(float)
    weights=[]
    ips=[]
    corrected=[]
    low=[]
    high=[]
    maxratio=0.
    unsupported=0
    if not rows:raise ValueError('empty')
    for row in rows:
        a=json.loads(row['receipt'])
        p=a.get('probabilities')
        if (not row['decision'] or row['decision'] in seen or not isinstance(p,list) or len(p)!=3 or
            not all(type(x) in [int,float] and isfinite(x) and 0<=x<=1 for x in p) or fsum(p)!=1):
            raise ValueError('unknown behavior or duplicate event')
        seen.add(row['decision'])
        j=row['choice']
        if type(j)!=int or not 0<=j<3 or not p[j] or a['choice']!=j:raise ValueError('invalid action')
        v=row['observed']
        cost=.4*int(j>0)
        if type(v) not in (float,int) or not -8.8-cost-1e-9<=v<=33.2-cost+1e-9:raise ValueError('invalid reward')
        t=target(a,k)
        unsupported+=int(any(x>0 and not y for x,y in zip(t,p)))
        maxratio=max(maxratio,max(x/y for x,y in zip(t,p) if y))
        w=t[j]/p[j]
        weights.append(w)
        group[(row['source'],row['repeat'],row['i'])]+=w
        baseline=[z['net'] for z in a['plan']['options']]
        if len(baseline)!=3 or any(not -8.8-.4*int(l>0)-1e-9<=x<=33.2-.4*int(l>0)+1e-9 for l,x in enumerate(baseline)):
            raise ValueError('invalid original prediction')
        ips.append((w-1)*v)
        corrected.append(fsum((x-y)*m for x,y,m in zip(t,p,baseline))+(w-1)*(v-baseline[j]))
        # Known realized action, two potential outcomes still unobserved.
        bounds=[(v,v) if l==j else (-8.8-.4*int(l>0),33.2-.4*int(l>0)) for l in range(3)]
        diffs=[sorted(((x-y)*l,(x-y)*r)) for (l,r),x,y in zip(bounds,t,p)]
        low.append(fsum(x[0] for x in diffs))
        high.append(fsum(x[1] for x in diffs))
    n=len(rows)
    def ess(values):
        ss=fsum(x*x for x in values)
        return fsum(values)**2/ss if ss else 0.
    paired=ess(group.values())
    reason='no support' if unsupported else 'weights' if maxratio>8 else 'low ESS' if min(ess(weights),paired)<30 else None
    return dict(n=n,independentDraws=len(group),ess=ess(weights),pairedEss=paired,maxWeight=max(weights),maxRatio=maxratio,
        sumWeight=fsum(weights),unsupported=unsupported,reason=reason,ips=None if reason else fsum(ips)/n,
        dr=None if reason else fsum(corrected)/n,bounds=[fsum(x)/n for x in (low,high)],fullPolicyIdentified=False)

def grade():
    records=read('credit')['rows']
    keys=['key','source','repeat','i','decision','binding','receipt','choice','observed']
    rows=[{k:r[k] for k in keys} for r in records]
    results={}
    for k in ['self','free','fair','reverse','best']:
        v=audit(rows,k)
        # Separate privileged check against fixed archival files after IPS.
        def exact(r):
            a=json.loads(r['receipt'])
            return fsum((x-y)*z['net'] for x,y,z in zip(target(a,k),a['probabilities'],r['branches']))
        oracle=fsum(exact(r) for r in records)/len(rows)
        assert v['bounds'][0]-1e-9<=oracle<=v['bounds'][1]+1e-9
        assert 2*v['independentDraws']==len(rows)
        results[k]={**v,'fixedOracle':oracle}
    return dict(unit='target minus conditional distribution per four fixed tasks',estimates=results)

if __name__=='__main__':
    out=grade()
    print(out)
    verify('support',out)
