"""Check the coupling over entire integer action intervals. The computed
effects condition on the actual pre-read path and exogenous file sequence.
No assumption of independent files is needed for this retrospective check.
"""
from itertools import product
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases
from oracle import GRID
from importlib.util import module_from_spec,spec_from_file_location

module=spec_from_file_location('sensitivity109',HERE.parent/'phase3-batch109/sensitivity.py')
replay=module_from_spec(module)
module.loader.exec_module(replay)
integrate,schedule=replay.integrate,replay.schedule


def cells(preferred, outcomes):
    # Each file is unchanged, changed-invalid, or changed-valid.
    success=tuple(int(o==2) for o in outcomes)
    before=(1 if preferred else 19)*GRID//20
    after=before if success[preferred] else (19 if preferred else 1)*GRID//20
    boundaries=sorted(set([0,before,after,GRID]))
    hits=redirect=total=0
    for lo,hi in zip(boundaries,boundaries[1:]):
        # Both ends of each interval must yield exactly the same actions.
        for point in (lo,hi-1):
            assert int(lo>=before)==int(point>=before)
            assert int(lo>=after)==int(point>=after)
        ref,act=int(lo>=before),int(lo>=after)
        assert ref in (preferred,act)
        if ref!=act:
            assert ref==preferred and not success[preferred]
            redirect+=hi-lo
        assert success[act]>=success[ref]
        visible={i:outcomes[i] for i in (preferred,act) if outcomes[i]!=0}
        aligned={k:v for k,v in visible.items() if k==ref}
        assert aligned==({ref:outcomes[ref]} if outcomes[ref]!=0 else {})
        total+=hi-lo
        hits+=(hi-lo)*(success[act]-success[ref])
    assert total==GRID
    return dict(cells=total,improved=hits,redirect=redirect,intervals=len(boundaries)-1)


def evaluate():
    algebra=[dict(preferred=p,outcomes=[x,y],**cells(p,(x,y)))
             for p,x,y in product((0,1),range(3),range(3))]
    spec,cases,_=load_cases()
    pairs=[]
    for case in cases:
        data={}
        for name in ('reference','all-labels','no-query','ungated'):
            with gzip.open(HERE/'traces'/(case['key']+'-'+name+'.json.gz')) as f:
                data[name]=json.load(f)['state']['records']
        plain=data['no-query']
        for name in ('reference','ungated'):
            observed=data[name]
            t,target=schedule(observed)
            assert all(a['priorDecision']['context']['conditionalEvidence']==b['priorDecision']['context']['conditionalEvidence']
                       for a,b in zip(observed,plain))
            row=dict(key=case['key'],arm=name,cohort=case['cohort'],bought=t is not None,
                     benefitCells=0,conditionalHits=0.,allLabelsLater=0.)
            if t is not None:
                original=plain[t]['priorDecision']
                assert target==SCOPES.index(max(SCOPES,key=original['behaviorProbabilities'].get))
                facts=tuple(2 if 0<=v<=1000 else 1 for v in case['values'][t])
                result=cells(target,facts)
                row.update(at=t-8,preferred=target,benefitCells=result['improved'],
                           conditionalHits=result['improved']/GRID)
                if name=='reference':
                    # No later query in either branch. Compare with the
                    # alternative belief consuming all verified labels.
                    alt=data['all-labels']
                    assert schedule(alt)==(t,target)
                    assert original['context']['conditionalEvidence']==alt[t]['priorDecision']['context']['conditionalEvidence']
                    a,_=integrate(case,alt,t,True)
                    b,_=integrate(case,plain,t,True)
                    assert a[0]-b[0]==result['improved']
                    later=sum((u-v)*GRID**(len(a)-i) for i,(u,v) in enumerate(zip(a,b),1) if i>1)
                    row.update(allLabelsLater=later/GRID**len(a),numerator=str(later),exponent=48*len(a))
            pairs.append(row)
    groups={}
    for cohort in sorted({c['cohort'] for c in cases}):
        group={}
        for arm in ('reference','ungated'):
            items=[r for r in pairs if r['cohort']==cohort and r['arm']==arm]
            hits=sum(r['benefitCells'] for r in items)/GRID
            reads=sum(r['bought'] for r in items)
            group[arm]=dict(hits=hits,reads=reads,net=10.5*hits-.4*reads)
            if arm=='reference':
                group[arm]['allLabelsLater']=sum(r['allLabelsLater'] for r in items)
        groups[cohort]=group
    return dict(classification='fixed pre-read histories, fixed stable files, no timing or population claim',
                outcomes=algebra,cohorts=groups,pairs=pairs)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    out=HERE/'coupling.json'
    result=evaluate()
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and result==json.loads(out.read_bytes())
    print(result['cohorts'])
