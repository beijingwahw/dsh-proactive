"""Marginal-only identification intervals for the immediate work credits.
Only the fixed two-file action rule is considered. No future or realized
return guarantee follows. Positive predictive advantage is not causal proof.
"""
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases, check, GRID


def immediate(p, q, price=.4):
    # p is preferred. The only beneficial outcome is preferred miss and
    # alternative hit. Every coupling of these marginals is achievable
    # by moving mass along the diagonal of a 2x2 contingency table.
    assert 0<=q<=p<=1
    a=max(0.,p+q-1)
    b=min(p,q)
    def endpoint(common):
        cells=[1-p-q+common,q-common,p-common,common]
        assert min(cells)>-1e-12
        check(sum(cells),1.)
        gain=(19*GRID//20-GRID//20)/GRID*10.5*cells[1]-price
        return dict(cells=cells,net=gain)
    return dict(lower=endpoint(b),upper=endpoint(a))


def audit(case):
    key=case['key']
    def read(arm):
        with gzip.open(HERE/'traces'/(key+'-'+arm+'.json.gz')) as stream:
            return json.load(stream)
    joint=read('joint')
    control=read('passive')['state']['records']
    paid=None
    for i,r in enumerate(joint['state']['records']):
        if not r['information']['attempts']:
            continue
        assert paid is None
        p,q=json.loads(joint['receipts'][i]['admission'])
        table=p['context']['jointGoal']
        s=table['preferred']
        other=SCOPES[1-SCOPES.index(s)]
        bounds=immediate(p['predictions'][s],p['predictions'][other])
        k=q['chosenModel']
        plan=q['context']['jointPlan']
        now=10.5*(q['predictions'][k]-q['predictions']['none'])-.4
        assert bounds['lower']['net']-1e-11<=now<=bounds['upper']['net']+1e-11
        movement=(19*GRID//20-GRID//20)/GRID
        check(now,10.5*movement*table['cells'][1 if s=='s0' else 2]-.4)
        if i==23:
            check(plan['buyGain'][k],now)
        def truth(row,j):
            return int(0<=case['values'][j][SCOPES.index(row['decision']['chosenModel'])]<=1000)
        def delta(j):
            return truth(joint['state']['records'][j],j)-truth(control[j],j)
        target=int(0<=case['values'][i][SCOPES.index(other)]<=1000 and
                   not 0<=case['values'][i][SCOPES.index(s)]<=1000)
        assert 0<=delta(i)<=target
        paid=dict(admission=q['id'],index=i-8,terminal=i==23,marginals=[p['predictions'][s],p['predictions'][other]],
                  conditionalOnMarginals=bounds,possibleImmediateImprovement=target,
                  forecastImmediateNet=now,realizedImmediateNet=10.5*delta(i)-.4,
                  forecastFullNet=plan['buyGain'][k],realizedFullNet=10.5*sum(delta(j) for j in range(i,24))-.4,
                  lateCredits=10.5*sum(delta(j) for j in range(i+5,24)))
    return dict(key=key,cohort=case['cohort'],paid=paid)


def evaluate():
    _,cases,_=load_cases()
    initial=json.loads((HERE/'first-pass.json').read_bytes())
    repeated=json.loads((HERE/'scores.json').read_bytes())
    assert initial['inputs']==repeated['inputs'] and initial['protocol']==repeated['protocol']
    count=0
    for first,final in zip(initial['paths'],repeated['paths'],strict=True):
        assert first['key']==final['key'] and first['pairs']==final['pairs']
        assert first['reasons']==final['reasons'] and first['loss']==final['loss']
        assert first['arms'].keys()==final['arms'].keys()
        for arm,a in first['arms'].items():
            b=final['arms'][arm]
            for k in ('queries','choices','misses'):
                assert a[k]==b[k]
            for phase in ('train','eval'):
                for k in ('actions','hits','reads','logicalNet','brier','priorBrier'):
                    assert a[phase][k]==b[phase][k]
            count+=1
    paths=list(map(audit,cases))
    groups={}
    for cohort in sorted({p['cohort'] for p in paths}):
        rows=[p['paid'] for p in paths if p['cohort']==cohort and p['paid'] is not None]
        group=dict(reads=len(rows),terminal=sum(x['terminal'] for x in rows),
            **{k:sum(x[k] for x in rows) for k in ('possibleImmediateImprovement','forecastImmediateNet',
                  'realizedImmediateNet','forecastFullNet','realizedFullNet','lateCredits')})
        check(float(group['realizedFullNet']),repeated['cohorts'][cohort]['contrasts']['logicalNet']['passive'])
        groups[cohort]=group
    return dict(interpretation='post hoc. Marginal-only bounds on immediate modeled lift net of a read, before hardware costs. Each table is ordered by the prior preference. Full horizon quotes are model conditional.',
                repeatedTrajectories=count,cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'bounds.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print(result['cohorts'])
