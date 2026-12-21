"""Mutate both decision copies. Validate semantic rejection without a digest check."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score


def verify_rejection():
    spec,cases,_=load_cases()
    for case in cases:
        with gzip.open(HERE/'traces'/(case['key']+'-joint.json.gz')) as f:
            source=json.load(f)
        records=source['state']['records']
        index=next((i for i,r in enumerate(records)
            if i<23 and r['information']['attempts'] and r['decision']['chosenModel']!=
                r['information']['observation']['scope'] and r['information']['decision']['context']['jointPlan']['waitOption']>0),None)
        if index is not None:
            break
    assert index is not None
    score(spec,case,'joint',source)
    # Change both the original serialized receipt and the replay copy.
    # The first successor already includes the paid evidence.
    for fault in ('invented shared posterior','fake disagreement','future evidence','double count','permuted cells',
                  'invented independence','wrong direction','forgot paired read','wrong composition'):
        trace=deepcopy(source)
        t=index+1
        r=trace['state']['records'][t]
        for d in (r['priorDecision'],r['decision']):
            model=d['context']['jointGoal']
            if fault=='invented shared posterior':
                model['commonProbability']+=.01
            elif fault=='fake disagreement':
                model['pair']='none'
            elif fault=='future evidence':
                model['sources'][0]=records[-1]['decision']['id']
            elif fault=='double count':
                model['counts'][1]+=1
            elif fault=='permuted cells':
                model['cells'][0]+=.01
                model['cells'][1]-=.01
            elif fault=='invented independence':
                model['independent']=True
            elif fault=='wrong direction':
                model['preferred']='s1' if model['preferred']=='s0' else 's0'
            elif fault=='forgot paired read':
                assert model['sources'][-2]==records[index]['information']['decision']['id']
                model['sources'].pop(-2)
            elif fault=='wrong composition':
                d['context']['predictionComposition']='unconditional'
        trace['receipts'][t]=dict(admission=json.dumps([r['priorDecision'],r['information']['decision']]),
                                  action=json.dumps(r['decision']))
        try:
            score(spec,case,'joint',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)
    for fault in ('history source','wrong consumer','wrong quote','response reference','fake redirect',
                  'fake policy suffix','revised version','forged action net','premature response',
                  'invented bound','short horizon','marginal instead of posterior','altered law','wait spend','forged gain','wait erased','quote inflated','candidate injected',
                  'missing probability','action relabeled','wrong parent','false reference probability','future gain',
                  'forged goal','replaced bytes','extra label','false memory','attempt reuse','resource cap',
                  'weight substitution','invent count','specialist reversal','action context','forget source'):
        trace=deepcopy(source)
        ledger=trace['state']
        r=ledger['records'][index]
        q,a=r['information']['decision'],r['decision']
        plan=q['context']['jointPlan']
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
            plan['remainingTasks']+=1
        elif fault=='wrong consumer':
            plan['consumer']='full-label-learning'
        elif fault=='wrong quote':
            plan['quotePolicy']='joint-lock.v1'
        elif fault=='response reference':
            ref['response']['reference']='s1' if ref['response']['reference']=='s0' else 's0'
        elif fault=='fake redirect':
            ref['response']['redirected']=not ref['response']['redirected']
        elif fault=='invented bound':
            plan['returnBoundClaimed']=True
        elif fault=='short horizon':
            plan['horizon']-=1
        elif fault=='marginal instead of posterior':
            k=a['chosenModel']
            marg=r['priorDecision']['predictions'][k]
            assert abs(a['predictions'][k]-marg)>1e-10
            a['predictions'][k]=marg
        elif fault=='altered law':
            ref['actionDistribution']['thresholds']['s0']+=1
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
            score(spec,case,'joint',trace)
        except AssertionError:
            print('rejected',fault)
        else:
            raise AssertionError(fault)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    verify_rejection()
