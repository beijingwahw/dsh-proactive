"""Mutate both receipt copies; rejection must survive agreement between them."""
from copy import deepcopy
import gzip
import json
from verify import HERE,load_cases,score


def run():
    spec,cases,_=load_cases()
    c=next(c for c in cases if c['key']=='8421348e5d2c6f4c')
    with gzip.open(HERE/'traces'/(c['key']+'-guard.json.gz')) as f:data=json.load(f)
    score(spec,c,'guard',data)
    assert data['state']['records'][23]['decision']['context']['suffix']['viability']['safe']==['s1']
    checks=[]
    def reject(name,mutate):
        d=deepcopy(data)
        rows=d['state']['records']
        mutate(rows,d)
        for i,row in enumerate(rows):
            d['receipts'][i]=dict(admission=json.dumps([row['priorDecision'],row['information']['decision']]),
                                  action=json.dumps(row['decision']))
        try:score(spec,c,'guard',d)
        except AssertionError:checks.append(name)
        else:raise AssertionError(name)
    for k,v in dict(assumedSuccess='s0',reason='protect',applied=False,priorDecisionId='future',
                    protectedPreferred='s0',referencePreferred='s0',extraPreferred='s0',
                    version='suffix-free.v1',rescue='unexecuted',scope='s1',source='foreign',
                    conditional=.5,followUps=[]).items():
        reject(k,lambda r,d:[r[23][a]['context']['suffix'].update({k:v}) for a in ('priorDecision','decision')])
    for k,v in dict(remaining=2,worlds=1,minimum=1,maximum=2,safe=['s0','s1']).items():
        reject(k,lambda r,d:[r[23][a]['context']['suffix']['viability'].update({k:v}) for a in ('priorDecision','decision')])
    for k,v in dict(guard=False,quotePolicy='suffix-free.v1',suffixWindows=3,condition='paid',
                    buyGain=-1.,waitOption=0.,returnBoundClaimed=True,missDecisionId='not-a-decision',
                    consumer='reference-only',preferred='s1').items():
        reject(k,lambda r,d:r[8]['information']['decision']['context']['referencePlan'].update({k:v}))
    reject('hidden fact',lambda r,d:r[22]['verdict']['accepted'].update(s1=not r[22]['verdict']['accepted']['s1']))
    reject('reference action',lambda r,d:r[9]['decision']['context']['referenceAction'].update(scope='s0'))
    reject('fake rescue',lambda r,d:r[9]['verdict'].update(goalAchieved=False))
    reject('net',lambda r,d:r[23]['verdict'].update(netValue=0))
    reject('remapped draw',lambda r,d:r[22]['decision']['context']['actionRandomization'].update(numerator=0))
    reject('unknown behavior',lambda r,d:r[23]['decision'].update(behaviorProbabilities=None))
    reject('pretend free',lambda r,d:r[9]['information']['decision']['context'].update(quotedCost=0))
    reject('misleading receipt',lambda r,d:r[23]['priorDecision']['predictions'].update(s1=.01))
    reject('policy',lambda r,d:r[22]['priorDecision'].update(policyVersion='reference-ungated.v1'))
    reject('scope label',lambda r,d:r[9]['information']['observation'].update(qualifies=True))
    reject('calibration',lambda r,d:d['state']['learner']['plasticity']['learner']['calibrator']['iso']['history'].append({'p':.5,'y':1}))
    reject('audit anchor',lambda r,d:d['state']['learner']['plasticity'].update(chainAnchor='f'*64))
    reject('fictional label',lambda r,d:d['state']['learner']['conditionalMemory']['arms']['s1'].update(successes=100))
    reject('cpu',lambda r,d:d['meters'][-1].update(user=31000000))
    reject('wall',lambda r,d:d['meters'][-1].update(wall=61000))
    reject('attempt',lambda r,d:d['state']['operations']['records'][-1]['attempts'][0].update(id=d['state']['operations']['records'][0]['attempts'][0]['id']))
    assert len(checks)==len(set(checks))
    print(json.dumps(dict(key=c['key'],rejected=checks)))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    run()
