"""Value at the observed purchase state, with exact post-purchase integration.

Waiting and never buying are identical until a policy buys. Once bought,
neither branch may buy again. Condition on the history available just before
that decision (including training), not on a later purchase, action or hit.
"""
import gzip
import json
import sys
from sensitivity import integrate, schedule
from verify import HERE, load_cases, SCOPES
from forecast import GRID


def condition(case, active, plain, masked=None):
    t, target=schedule(active)
    if t is None:
        for a,b in zip(active,plain):
            assert a['decision']['chosenModel']==b['decision']['chosenModel']
        return None
    assert schedule(plain)==(None,None)
    for a,b in zip(active[:t],plain[:t]):
        for stage in ('priorDecision','decision'):
            for k in ('predictions','behaviorProbabilities','chosenModel'):
                assert a[stage][k]==b[stage][k]
        assert a['verdict']['goalAchieved']==b['verdict']['goalAchieved']
    # Only the task state is conditioned on. The original action draw is
    # used solely to verify the factual branch, not to select outcomes.
    before = active[t]['priorDecision']['context']['conditionalEvidence']
    assert plain[t]['priorDecision']['context']['conditionalEvidence']==before
    assert not any(r['information']['attempts'] for r in active[t+1:])
    with_read,_=integrate(case,active,t,True)
    without,_=integrate(case,plain,t,True)
    exp=24-t
    def contrast(counterfactual):
        nums = [a-b for a,b in zip(with_read,counterfactual)]
        exact = sum(d*GRID**(exp-k) for k,d in enumerate(nums,1))
        by_lag = [n/GRID**k for k,n in enumerate(nums,1)]
        assert abs(sum(by_lag)-exact/GRID**exp)<1e-12
        return dict(numerator=str(exact),hits=exact/GRID**exp,
                    now=by_lag[0],future=sum(by_lag[1:5]),later=sum(by_lag[5:]))
    result = dict(at=t-8,target=SCOPES[target],denominatorExponent=48*exp,
                  versusNoRead=contrast(without))
    if masked is not None:
        assert schedule(masked)==(t,target)
        assert masked[t]['priorDecision']['context']['conditionalEvidence']==before
        hidden,_=integrate(case,masked,t,False)
        result['versusMasked']=contrast(hidden)
        assert result['versusMasked']['now']==0.
    return result


def evaluate():
    spec,cases,_=load_cases()
    paths=[]
    for case in cases:
        rows={}
        for name in ('stopping','masked','consume','no-query'):
            with gzip.open(HERE/'traces'/(case['key']+'-'+name+'.json.gz')) as f:
                rows[name]=json.load(f)['state']['records']
        s=condition(case,rows['stopping'],rows['no-query'],rows['masked'])
        c=condition(case,rows['consume'],rows['no-query'])
        paths.append(dict(key=case['key'],cohort=case['cohort'],stopping=s,consume=c))
    groups={}
    for group in sorted({p['cohort'] for p in paths}):
        cohort=[p for p in paths if p['cohort']==group]
        summary={}
        for arm,contrast,name in [('stopping','versusNoRead','purchase'),
                                  ('stopping','versusMasked','feedback'),
                                  ('consume','versusNoRead','consume')]:
            items=[p[arm][contrast] for p in cohort if p[arm]]
            row={k:sum(q[k] for q in items) for k in ('hits','now','future','later')}
            cost=spec['costs']
            row['logicalNet']=(cost['success']+cost['miss'])*row['hits']-cost['read']*len(items)*(name!='feedback')
            summary[name]=row
        summary['pairedLogicalDelta']=summary['purchase']['logicalNet']-summary['consume']['logicalNet']
        groups[group]=summary
    return dict(classification='one observed pre-purchase history per path and policy, exact integration from decision onward, fixed files, no compute or population claim',
                cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    result=evaluate()
    file=HERE/'purchase.json'
    if sys.argv[1:]==['--record']:
        with file.open('x') as out:
            json.dump(result,out,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result['cohorts'])
