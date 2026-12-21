"""Use admitted receipts, change bits and factual labels ONLY.
No file bytes, benchmark values, target traces or unselected labels are inputs.
"""
from fractions import Fraction
from collections import Counter
from math import isfinite

GRID=2**48
SCOPES=('s0','s1')
LOW,HIGH=-35.6,132.8
# Four future windows after one saved hit. The gate protects the prefix.
MIN_DELTA,MAX_DELTA=-.4,52.1


def view(records):
    """Whitelist the feedback available at the logger boundary."""
    assert len(records)==24
    result=[]
    for r in records:
        a,q=r['decision'],r['information']['decision']
        v=r['verdict']
        assert r['applied'] and v['conditionalEligible'] and type(v['goalAchieved']) is bool
        assert v['changed']==dict.fromkeys(SCOPES,True)
        seen=a['context']['observedRevision']
        u=a['context']['actionRandomization']['numerator']
        assert type(u) is int and 0<=u<GRID
        row=dict(id=a['id'],info=q['id'],parent=r['priorDecision']['id'],chosen=SCOPES.index(a['chosenModel']),
            hit=int(v['goalAchieved']),draw=u,purchase=q['chosenModel'],
            inspected=None if seen is None else (SCOPES.index(seen['scope']),int(seen['qualifies'])),
            offer=q['context'].get('auditOffer'),law=q['behaviorProbabilities'],
            random=q['context'].get('randomization'))
        result.append(row)
    return result


def reference(rows):
    """All passive hit trajectories compatible with verified feedback.
    These fixtures have two change bits equal to one at each window.
    Branch only on a hidden passive label. Never impute its probability.
    """
    from game import region, pref, update, counts, project, initial
    worlds={((project(initial),)*2,0)}
    paid=0
    ambiguous=[]
    for i,r in enumerate(rows):
        observed={r['chosen']:r['hit']}
        if r['inspected'] is not None:
            j,y=r['inspected']
            if j in observed:assert observed[j]==y
            observed[j]=y
            paid+=1
        forced=region(r['draw'])
        after=set()
        for m,lead in worlds:
            j=pref(m,counts(i)) if forced is None else forced
            for y in ([observed[j]] if j in observed else [0,1]):
                delta=lead+r['hit']-y
                assert delta>=0
                after.add((update(m,j,y),delta))
        worlds=after
        if len(worlds)>1:ambiguous.append(i)
    gains=sorted({lead for _,lead in worlds})
    assert paid<=1 and 0<=gains[0]<=gains[-1]<=5*paid
    return dict(possibleHits=gains,ambiguous=ambiguous,
        lower=(105*gains[0]-4*paid)/10,upper=(105*gains[-1]-4*paid)/10)


def path(rows,arm):
    assert arm in ('targeted','uniform') and len(rows)==24
    reach=Fraction(1)
    contexts=[]
    target=stop=None
    cap=51 if arm=='targeted' else 0
    for i,r in enumerate(rows[8:],8):
        offer=r['offer']
        if stop is not None:
            assert offer is None and r['random'] is None and r['inspected'] is None
            assert r['purchase']=='none' and r['law']=={'none':1}
            continue
        assert offer and offer['pending'] is (target is None)
        assert offer['previousDecisionId']==rows[i-1]['id']
        assert offer['suffixWindows']==4
        if offer['proposal']:
            assert target is None
            target=i
        balance=cap if target is None or target==i else 0
        num=GRID*(1+balance*int(target==i))//(25-i+balance)
        p=Fraction(num,GRID)
        key='inspect:'+offer['preferred']
        b=r['law']
        assert b=={key:float(p),'none':float(1-p)}
        assert all(type(x) in (int,float) and isfinite(x) and 0<x<1 for x in b.values())
        draw=r['random']['numerator']
        assert type(draw) is int and 0<=draw<GRID and offer['cut']==num
        assert r['purchase']==(key if draw<num else 'none')
        assert (r['inspected'] is not None)==(draw<num)
        contexts.append(dict(window=i,decision=r['info'],parent=r['parent'],cell=offer['cell'],
            reach=float(reach),hazard=b[key],proposal=offer['proposal'],logged=r['purchase']))
        if draw<num:
            stop=i
            reach*=p
        else:reach*=1-p
    assert 0<reach<1
    matched=stop==target
    # Early off-target purchases censor the counterfactual stopping time.
    # They have zero path weight, never a fictitious observed target action.
    hits=sum(r['hit'] for r in rows[8:])
    y=(105*hits-352-4*int(stop is not None))/10
    assert LOW<=y<=HIGH
    return dict(contexts=contexts,window=stop,target=target,censored=stop is not None and target is None,
        matched=matched,probability=float(reach),weight=float(1/reach) if matched else 0.,
        logicalNet=y,bounds=reference(rows))


def diagnostics(rows):
    n=len(rows)
    w=[r['weight'] for r in rows]
    total=sum(w)
    ess=total**2/sum(x*x for x in w) if total else 0
    share=max(w)/total if total else None
    matched=[r for r in rows if r['matched']]
    blocks=sorted({r['block'] for r in matched})
    proposals={c['cell'] for r in rows for c in r['contexts'] if c['proposal']}
    observed=Counter(c['cell'] for r in matched for c in r['contexts'] if c['proposal'])
    missing=sorted(proposals-set(observed))
    reasons=[]
    if ess<30:reasons.append('path ESS below 30')
    if blocks!=list(range(5)):reasons.append('missing block')
    if missing:reasons.append('missing realized proposal cell')
    if share is None or share>.1:reasons.append('excessive normalized weight')
    result=dict(paths=n,matched=len(matched),ess=ess,maxWeight=max(w),maxShare=share,weightSum=total,
        blocks=blocks,matchingCells=dict(observed),missing=missing,reasons=reasons,
        rewardRange=[LOW,HIGH],coupledRange=[MIN_DELTA,MAX_DELTA],
        estimate=None,completion=None,advantageOnNewTasks=None)
    if reasons:return result
    ht=sum(r['weight']*r['logicalNet'] for r in rows)/n
    # These are HT estimates of two population endpoints, NOT a confidence interval.
    endpoints=[sum(r['weight']*r['bounds'][k] for r in rows)/n for k in ('lower','upper')]
    result['estimate']=dict(logicalNetHT=ht,coupledEndpointHT=endpoints)
    # Independent audit tapes replay the SAME fixed action tape and tasks.
    # One match reveals the deterministic logical outcome for that tape.
    # Missing tapes retain the entire admissible range (no extrapolation).
    groups={}
    for r in rows:groups.setdefault((r['base'],r['order']),[]).append(r)
    assert len(groups)==30 and all(len(v)==4 for v in groups.values())
    covered=[]
    for g in groups.values():
        m=[r for r in g if r['matched']]
        if m:
            assert all((r['logicalNet'],r['bounds'])==(m[0]['logicalNet'],m[0]['bounds']) for r in m)
            covered.append(m[0])
    absent=30-len(covered)
    result['completion']=dict(uniqueTapes=len(covered),unobserved=absent,
        absolute=[(sum(r['logicalNet'] for r in covered)+absent*x)/30 for x in (LOW,HIGH)],
        coupled=[(sum(r['bounds'][k] for r in covered)+absent*x)/30
                 for k,x in [('lower',MIN_DELTA),('upper',MAX_DELTA)]])
    return result
