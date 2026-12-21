"""Audit support for one deterministic stopping rule, without its suffix.
No unobserved file validity or alternate execution is used by this audit.
All decisions and raw outcomes remain available in the paired traces.
"""
from pathlib import Path
from collections import Counter
import gzip
import json
import sys
from math import isfinite
from verify import HERE,load_cases,price,GRID,SCOPES,check

def behavior(row,h):
    d=row['information']['decision']
    arm=row['priorDecision']['context']['actionDistribution']['preferred']
    key='inspect:'+arm
    b=d['behaviorProbabilities']
    if not isinstance(b,dict) or set(b)!={key,'none'} or any(type(x) not in (int,float) or not isfinite(x) or not 0<x<1 for x in b.values()):
        raise ValueError('missing or unsupported logged behavior')
    expected=GRID//(1+h)/GRID
    if b[key]!=expected or b['none']!=1-expected:raise ValueError('wrong stopping hazard')
    u=d['context']['randomization']['numerator']
    if type(u)!=int or not 0<=u<GRID or d['chosenModel']!=(key if u<GRID//(1+h) else 'none'):
        raise ValueError('draw and law disagree')
    return b[key],key

def scan(run):
    trace=run['state']['records']
    reach=1.
    target=None
    context=[]
    for i,r in enumerate(trace[8:],8):
        h=24-i
        prob,key=behavior(r,h)
        p,q=r['priorDecision'],r['information']['decision']
        c=q['context']['auditOffer']
        assert c['previousDecisionId']==trace[i-1]['decision']['id']
        j=c['preferred'];alt=SCOPES[1-SCOPES.index(j)]
        now=sum(p['predictions'][s]*p['behaviorProbabilities'][s] for s in SCOPES)
        plan={'cell':c['cell']}
        _,gain=price(plan,'timing',h,now,p,j,alt)
        pick=gain>1e-12 and target is None
        if pick:target=i
        # Keep a stable pointer to the exact full context with each logged
        # action. No table of generic contexts or imputed action propensities.
        context.append(dict(decision=q['id'],parent=p['id'],cell=c['cell'],window=i,
            reach=reach,probability=prob,logged=q['chosenModel'],targetBuys=pick,margin=gain))
        if q['chosenModel']==key:
            assert r['applied'] and r['verdict']['conditionalEligible']
            actual=r['decision']['chosenModel']
            ref=r['decision']['context']['referenceAction']['scope']
            read=r['information']['observation']
            if ref!=actual:assert ref==read['scope'] and not read['qualifies']
            y=int(ref!=actual and r['verdict']['goalAchieved'])
            reward=10.5*y-.4
            assert -.4<=reward<=10.1
            return dict(context=context,window=i,weight=1/(reach*prob) if target==i else 0.,
                target=target,paidHit=y,immediate=reward)
        reach*=1-prob
    return dict(context=context,window=None,weight=1/reach if target is None else 0.,
        target=target,paidHit=None,immediate=0.)

def summarize(rows):
    w=[r['weight'] for r in rows]
    ess=sum(w)**2/sum(x*x for x in w) if any(w) else 0.
    observed=Counter(r['context'][-1]['cell'] for r in rows if r['window'] is not None)
    target=Counter(e['cell'] for r in rows for e in r['context'] if e['targetBuys'])
    missing=sorted(set(target)-set(observed))
    reasons=[]
    if missing:reasons.append('target cell without a realized audit')
    if ess<10:reasons.append('path ESS below diagnostic floor 10')
    if sum(w) and max(w)/sum(w)>.2:reasons.append('one path exceeds 20% of matched weight')
    return dict(paths=len(rows),matching=sum(x>0 for x in w),ess=ess,maxWeight=max(w),
        maxShare=max(w)/sum(w) if sum(w) else None,observed=dict(observed),targetObserved=dict(target),
        noSamples=missing,immediateBounds=[-.4,10.1],conditionalSupport=True,
        status='insufficient evidence' if reasons else 'diagnostic only',reasons=reasons,estimatedAdvantage=None)

def run():
    _,cases,_=load_cases()
    logs=[]
    for folder in ('traces','mirror'):
        for c in cases:
            name=folder+'/'+c['key']+'-lottery.json.gz'
            t=json.load(gzip.open(HERE/name))
            row=scan(t)
            logs.append(dict(trace=name,block=c['block'],**row))
            for bad in [None,{'none':1.},dict.fromkeys(t['state']['records'][8]['information']['decision']['candidates'],.5)]:
                first=t['state']['records'][8]
                first['information']['decision']['behaviorProbabilities']=bad
                try:behavior(first,16)
                except ValueError:pass
                else:raise AssertionError('invalid probability accepted')
    return dict(result=summarize(logs),paths=logs,unit='work-credit per path vs no read at the stopping window',
        limits='Matching the time does not identify arbitrary suffix policies. The matched controller uses reference feedback only. Pairs and orders share blocks.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    data=run()
    path=HERE/'support.json'
    print(data['result'])
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:json.dump(data,f,indent=2,allow_nan=False)
    else:assert json.loads(path.read_bytes())==data
