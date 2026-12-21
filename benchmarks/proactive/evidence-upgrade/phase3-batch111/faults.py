"""Mutate both decision copies. Validate semantic rejection without a digest check."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score


def verify_rejection():
    spec,cases,_=load_cases()
    for case in cases:
        with gzip.open(HERE/'traces'/(case['key']+'-tracking.json.gz')) as f:
            source=json.load(f)
        records=source['state']['records']
        index=next((i for i,r in enumerate(records)
            if r['information']['attempts'] and r['decision']['chosenModel']!=
                r['decision']['context']['referenceAction']['scope']),None)
        if index is not None:
            break
    assert index is not None
    score(spec,case,'tracking',source)
    for fault in ('miss parent','unearned access','wait erased','quote inflated','candidate injected',
                  'missing probability','action relabeled','wrong parent','control scope','label rule',
                  'forged goal','replaced bytes','extra label','false memory','attempt reuse','resource cap',
                  'weight substitution','invent count','specialist reversal','action context','forget source'):
        trace=deepcopy(source)
        ledger=trace['state']
        r=ledger['records'][index]
        q,a=r['information']['decision'],r['decision']
        plan=q['context']['referencePlan']
        ref=a['context']['referenceAction']
        m=r['priorDecision']['context']['conditionalEvidence']['arms']['s0']
        if fault=='weight substitution':
            m['weight']+=.01
        elif fault=='invent count':
            m['successes']+=1
        elif fault=='specialist reversal':
            m['mass'][0]+=.01
            m['mass'][1]-=.01
        elif fault=='action context':
            a['context']['conditionalEvidence']['arms']['s1']['weight']+=.01
        elif fault=='forget source':
            ledger['learner']['conditionalMemory']['arms']['s1']['weight']=.123456
        elif fault=='miss parent':
            plan['missDecisionId']=a['id']
        elif fault=='unearned access':
            plan['enabled']=False
        elif fault=='wait erased':
            assert plan['waitOption']>0
            plan['waitOption']=0
        elif fault=='quote inflated':
            plan['buyGain']+=1
            q['context']['predictedGain'][q['chosenModel']]+=1
        elif fault=='candidate injected':
            q['candidates'].append('inspect:'+a['chosenModel'])
        elif fault=='missing probability':
            a['behaviorProbabilities']=None
        elif fault=='action relabeled':
            a['chosenModel']=ref['scope']
        elif fault=='wrong parent':
            ref['priorId']=a['id']
        elif fault=='control scope':
            ref['scope']=a['chosenModel']
        elif fault=='label rule':
            ref['rule']='reference-all.v1'
        elif fault=='forged goal':
            r['verdict']['netValue']+=10
        elif fault=='replaced bytes':
            r['information']['observation']['bytes']=r['observation']['files'][a['chosenModel']]
        elif fault=='extra label':
            ledger['learner']['plasticity']['learner']['calibrator']['iso']['history'].append({'p':.5,'y':1})
        elif fault=='false memory':
            ledger['learner']['conditionalMemory']['arms']['s0']=[1/6]*6
        elif fault=='attempt reuse':
            ops=ledger['operations']['records']
            ops[-1]['attempts'][0]['id']=ops[0]['attempts'][0]['id']
        elif fault=='resource cap':
            trace['meters'][-1]['wall']+=60001
        trace['receipts'][index]=dict(admission=json.dumps([r['priorDecision'],q]),action=json.dumps(a))
        try:
            score(spec,case,'tracking',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    verify_rejection()
