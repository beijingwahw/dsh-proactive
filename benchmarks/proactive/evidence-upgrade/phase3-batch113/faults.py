"""Mutate both decision copies. Validate semantic rejection without a digest check."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score


def verify_rejection():
    spec,cases,_=load_cases()
    for case in cases:
        with gzip.open(HERE/'traces'/(case['key']+'-audited.json.gz')) as f:
            source=json.load(f)
        records=source['state']['records']
        index=next((i for i,r in enumerate(records)
            if r['information']['attempts'] and r['decision']['chosenModel']!=
                r['information']['observation']['scope'] and r['information']['decision']['context']['futureLabel']['waitOption']>0),None)
        if index is not None:
            break
    assert index is not None
    score(spec,case,'audited',source)
    # The first review is necessarily before any corroboration. Mutate
    # both copies, including the original strings admitted by the host.
    changes={
        'future evidence':('followUps',[records[-1]['decision']['id']]),
        'false source':('source',records[index]['decision']['id']),
        'wrong scope':('scope',records[index]['decision']['chosenModel']),
        'unearned likelihood':('fullLikelihood',.8),
        'invented retirement':('defeatAt',1),
        'age reset':('age',0),
        'wrong shadow':('shadowP',.9999),
        'erased challenge':('reason','expired')}
    for fault,(field,value) in changes.items():
        trace=deepcopy(source)
        t=index+1
        r=trace['state']['records'][t]
        for d in (r['priorDecision'],r['decision']):
            assert d['context']['readReview'][field]!=value
            d['context']['readReview'][field]=value
        trace['receipts'][t]=dict(admission=json.dumps([r['priorDecision'],r['information']['decision']]),
                                  action=json.dumps(r['decision']))
        try:
            score(spec,case,'audited',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)
    for fault in ('history source','unearned access','wait erased','quote inflated','candidate injected',
                  'missing probability','action relabeled','wrong parent','duplicate probability','future gain',
                  'forged goal','replaced bytes','extra label','false memory','attempt reuse','resource cap',
                  'weight substitution','invent count','specialist reversal','action context','forget source'):
        trace=deepcopy(source)
        ledger=trace['state']
        r=ledger['records'][index]
        q,a=r['information']['decision'],r['decision']
        plan=q['context']['futureLabel']
        ref=a['context']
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
        elif fault=='history source':
            plan['sources'][-1]=a['id']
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
            a['chosenModel']=r['information']['observation']['scope']
        elif fault=='wrong parent':
            ref['actionLawSource']=a['id']
        elif fault=='duplicate probability':
            plan['extraLabelProbability']=1
        elif fault=='future gain':
            plan['stepGoalLift'][0]-=.1
        elif fault=='forged goal':
            r['verdict']['netValue']+=10
        elif fault=='replaced bytes':
            o=r['information']['observation']
            before=r['baseline'][o['scope']]
            assert before!=o['bytes']
            o['bytes']=before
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
            score(spec,case,'audited',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    verify_rejection()
