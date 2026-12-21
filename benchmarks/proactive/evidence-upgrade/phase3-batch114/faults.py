"""Mutate both decision copies. Validate semantic rejection without a digest check."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score


def verify_rejection():
    spec,cases,_=load_cases()
    for case in cases:
        with gzip.open(HERE/'traces'/(case['key']+'-responsive.json.gz')) as f:
            source=json.load(f)
        records=source['state']['records']
        index=next((i for i,r in enumerate(records)
            if i<23 and r['information']['attempts'] and r['decision']['chosenModel']!=
                r['information']['observation']['scope'] and r['information']['decision']['context']['stopping']['waitOption']>0),None)
        if index is not None:
            break
    assert index is not None
    score(spec,case,'responsive',source)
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
            score(spec,case,'responsive',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)
    for fault in ('history source','wrong consumer','wrong quote','response reference','fake redirect',
                  'fake policy suffix','revised version','forged action net','premature response',
                  'current','label','actionFeedback','hidden extra','wait spend','forged gain','wait erased','quote inflated','candidate injected',
                  'missing probability','action relabeled','wrong parent','false reference probability','future gain',
                  'forged goal','replaced bytes','extra label','false memory','attempt reuse','resource cap',
                  'weight substitution','invent count','specialist reversal','action context','forget source'):
        trace=deepcopy(source)
        ledger=trace['state']
        r=ledger['records'][index]
        q,a=r['information']['decision'],r['decision']
        plan=q['context']['stopping']
        ref=a['context']
        m=r['priorDecision']['context']['conditionalEvidence']['arms']['s0']
        if fault=='fake policy suffix':
            q['policyVersion']+='/restart'
        elif fault=='revised version':
            a['policyVersion']=a['policyVersion'].replace('/full/','/static/')
            assert a['policyVersion']!=r['priorDecision']['policyVersion']
        elif fault=='forged action net':
            ref['expectedNetValue'][a['chosenModel']]+=.4
        elif fault=='premature response':
            q['context']['response']=deepcopy(ref['response'])
        elif fault=='weight substitution':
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
            plan['windowChanges']['s0'][-1]=False
        elif fault=='wrong consumer':
            plan['consumer']='full-label-learning'
        elif fault=='wrong quote':
            plan['quotePolicy']='responsive-lock.v1'
        elif fault=='response reference':
            ref['response']['reference']='s1' if ref['response']['reference']=='s0' else 's0'
        elif fault=='fake redirect':
            ref['response']['redirected']=not ref['response']['redirected']
        elif fault in ('current','label','actionFeedback'):
            plan['creditComponents'][q['chosenModel']][fault]+=.001
        elif fault=='hidden extra':
            plan['omissionGoals'][q['chosenModel']]+=.1
        elif fault=='wait spend':
            plan['waitSpendProbability']+=.01
        elif fault=='forged gain':
            q['context']['predictedGain'][q['chosenModel']]+=.1
        elif fault=='wait erased':
            assert plan['waitOption']>0
            plan['waitOption']=0
        elif fault=='quote inflated':
            plan['buyGain'][q['chosenModel']]+=1
            q['context']['predictedGain'][q['chosenModel']]+=1
        elif fault=='candidate injected':
            q['candidates'].append('inspect:'+a['chosenModel'])
        elif fault=='missing probability':
            a['behaviorProbabilities']=None
        elif fault=='action relabeled':
            a['chosenModel']=r['information']['observation']['scope']
        elif fault=='wrong parent':
            ref['actionLawSource']=a['id']
        elif fault=='false reference probability':
            plan['referenceImmediate']['none']+=.1
        elif fault=='future gain':
            plan['expectedGoals']['none']-=.1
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
            score(spec,case,'responsive',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    verify_rejection()
