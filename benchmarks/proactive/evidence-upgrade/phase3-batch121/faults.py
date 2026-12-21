"""Mutate the saved record and both admission receipts together."""
import gzip
import json
from copy import deepcopy
from verify import HERE,load_cases,score,distribution,ARMS

def run():
    spec,cases=load_cases()
    case=cases[0]
    checks=[]
    for arm in ARMS:
        data=json.load(gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')))
        score(spec,case,arm,data)
        def reject(key,mutation):
            bad=deepcopy(data)
            rows=bad['state']['records']
            q=rows[8]['information']['decision']
            mutation(rows,q,bad)
            for i,r in enumerate(rows):
                bad['receipts'][i]=dict(admission=json.dumps([r['priorDecision'],r['information']['decision']]),
                                        action=json.dumps(r['decision']))
            try:score(spec,case,arm,bad)
            except AssertionError:checks.append(arm+'/'+key)
            else:raise AssertionError(key)
        corrupt=dict(previousDecisionId='future',forecast=-.1,cell='hidden',reason='acquired',
                     returnBoundClaimed=True,remainingTasks=15,version='audit-forged.v1')
        corrupt.update(modelDigest='0'*64,samples=9000,variant='other',rawForecast=-1,
                       waitOption=123.,buyGain=123.,upper=123.,suffixWindows=99,cut=0,pending=False)
        reject('entropy source',lambda r,q,t:q['context']['randomization'].update(sourceId='action'))
        reject('entropy value',lambda r,q,t:q['context']['randomization'].update(numerator=0))
        reject('imputed propensity',lambda r,q,t:q.update(behaviorProbabilities={k:.5 for k in q['candidates']}))
        reject('one grid step',lambda r,q,t:q['context']['auditOffer'].update(cut=q['context']['auditOffer']['cut']+1))
        reject('proposal',lambda r,q,t:q['context']['auditOffer'].update(proposal=not q['context']['auditOffer']['proposal']))
        reject('boolean',lambda r,q,t:q['context']['auditOffer'].update(pending=1))
        reject('changed',lambda r,q,t:r[8]['verdict']['changed'].update(s0=False))
        reject('timing-only',lambda r,q,t:t['state']['config'].update(acquisitionRule='audit-lottery.v1'))
        for k,v in corrupt.items():
            reject(k,lambda r,q,t:q['context']['auditOffer'].update({k:v}))
        reject('unknown propensity',lambda r,q,t:q.update(behaviorProbabilities=None))
        reject('prediction',lambda r,q,t:q['predictions'].update(none=.999))
        reject('unmetered',lambda r,q,t:t['meters'][8].update(user=-1))
        reject('old policy',lambda r,q,t:q.update(policyVersion='audit-lottery.v1'))
        reject('context',lambda r,q,t:q['context'].update(parentDecisionId='other'))
        reject('fake success',lambda r,q,t:r[7]['verdict'].update(goalAchieved=not r[7]['verdict']['goalAchieved']))
        reject('remapped draw',lambda r,q,t:r[7]['decision']['context']['actionRandomization'].update(numerator=0))
        reject('chain',lambda r,q,t:t['state']['learner']['plasticity'].update(chainAnchor='0'*64))
        from estimate import path, view
        projected=view(data['state']['records'])
        assert path(projected,arm)
        for i in [*range(8,24),None]:assert len(distribution(i,arm))==17
        # Censor all unobserved file contents and alter every unselected label.
        # The estimator must be identical and never ask for those keys.
        hidden=deepcopy(data['state']['records'])
        for r in hidden:
            r['verdict'].pop('accepted')
            del r['observation'],r['baseline'],r['priorDecision']['context']
        assert view(hidden)==projected
        for bad in (None,{'none':1},{'none':float('nan')}):
            broken=deepcopy(projected)
            broken[8]['law']=bad
            try:path(broken,arm)
            except AssertionError:checks.append(arm+'/missing-law-'+str(bad))
            else:raise AssertionError('missing probability')
    assert len(checks)==len(set(checks))
    return checks

if __name__=='__main__':
    import sys
    if not __debug__:raise RuntimeError('assertions required')
    names=run()
    dest=HERE/'faults.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x') as f:json.dump(names,f,indent=2)
    else:assert json.loads(dest.read_bytes())==names
    print('rejected',len(names))
