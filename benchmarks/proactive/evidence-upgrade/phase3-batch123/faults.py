"""Alter persisted history AND the original decision receipts together."""
from copy import deepcopy
import gzip
import json
import sys
from verify import HERE, load_cases, score


def run():
    spec,cases,_=load_cases()
    c=cases[0]
    checks=[]
    for arm in ['active','first','immediate','masked','omit','shuffled','frozen','reset']:
        name=c['key']+'-'+arm+'.json.gz'
        with gzip.open(HERE/'traces'/name) as f:t=json.load(f)
        score(spec,c,arm,t)
        def reject(label,mutate):
            b=deepcopy(t)
            rows=b['state']['records']
            q=rows[8]['information']['decision']
            mutate(rows,q,b)
            for i,r in enumerate(rows):
                b['receipts'][i]=dict(admission=json.dumps([r['priorDecision'],r['information']['decision']]),
                                      action=json.dumps(r['decision']))
            try:score(spec,c,arm,b)
            except AssertionError:checks.append(arm+'/'+label)
            else:raise AssertionError((arm,label))
        for k,v in [('modelDigest','fake'),('tick',9),('mode','unregistered'),
                    ('posterior',[.73,.82]),('version','unstable'),('sources',['future']),
                    ('binary',1),('counts',[[0]*4]*2 if arm!='reset' else [[1]*4]*2)]:
            def corrupt(r,q,t):
                for key in ['priorDecision','decision']:r[8][key]['context']['temporalGoal'][k]=v
            reject(k,corrupt)
        reject('missing probability',lambda r,q,t:q.update(behaviorProbabilities=None))
        reject('wrong action',lambda r,q,t:r[8]['decision']['context'].update(actionLawSource='other'))
        reject('prior',lambda r,q,t:r[8]['priorDecision']['predictions'].update(s1=.9999))
        reject('redirect',lambda r,q,t:r[8]['decision'].update(behaviorProbabilities={'s0':.5,'s1':.5}))
        reject('future source',lambda r,q,t:r[9]['priorDecision']['context']['temporalGoal']['sources'].append(r[10]['decision']['id']))
        reject('charge',lambda r,q,t:r[8]['verdict'].update(netValue=42))
        reject('fake success',lambda r,q,t:r[7]['verdict'].update(goalAchieved=not r[7]['verdict']['goalAchieved']))
        reject('chain',lambda r,q,t:t['state']['learner']['plasticity'].update(chainAnchor='f'*64))
        if arm in ['active','first','immediate','masked','omit']:
            for k,v in [('currentActionLocked',arm!='first'),('gridIntervals',32),('terminal',True),
                        ('byScope' if arm=='first' else 'purchase',[[.1],[.1]] if arm=='first' else [.1,.1]),('horizon',5),('returnBoundClaimed',True)]:
                reject('plan '+k,lambda r,q,t:q['context']['temporalPlan'].update({k:v}))
        if arm in ['active','immediate','masked','omit','first']:
            reject('forecast',lambda r,q,t:q['predictions'].update(none=.01))
            reject('net gain',lambda r,q,t:q['context']['predictedGain'].update(none=2.))
            reject('free read',lambda r,q,t:q['context'].update(quotedCost=0.))
            reject('rewritten consumer',lambda r,q,t:q['context']['temporalPlan'].update(consumer='other'))
            reject('false redirect',lambda r,q,t:r[8]['decision']['context']['response'].update(
                redirected=not r[8]['decision']['context']['response']['redirected']))
            reject('response id',lambda r,q,t:r[8]['decision']['context']['response'].update(priorId='other'))
            if arm!='first':
                reject('option immediate',lambda r,q,t:q['context']['temporalPlan'].update(immediate=[.1,.1]))
                for k in ['wait','base','now']:
                    reject('option '+k,lambda r,q,t:q['context']['temporalPlan'].update({k:-1}))
        if arm=='first':
            reject('invalidated read',lambda r,q,t:r[8]['information']['observation'].update(bytes='invalid'))
        else:
            reject('unpaid evidence',lambda r,q,t:r[8]['information'].update(attempts=1-r[8]['information']['attempts']))
    assert len(set(checks))==len(checks)
    return checks


if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    result=run()
    path=HERE/'faults.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:json.dump(result,f,indent=2)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print('rejected',len(result))
