"""Tamper with persisted decisions and receipts together."""
import json,gzip,sys
from copy import deepcopy
from verify import HERE,score,load


def run():
    data,_=load()
    c=data['cases'][0]
    rejected=[]
    for mode in ['blend','blind','anchor','reset','shuffle','track','static']:
        with gzip.open(HERE/'traces'/(c['key']+'-'+mode+'.json.gz')) as f:t=json.load(f)
        score(mode,c,t,set())
        def fail(label,mutate,i=0):
            # Shallow-copy the immutable prefix and suffix. Only replace the
            # targeted task and checkpoint, then rebuild the original receipts.
            bad=dict(t,windows=list(t['windows']),checkpoints=deepcopy(t['checkpoints']))
            w=bad['windows'][i]=deepcopy(t['windows'][i])
            r=w['saved']['records'][0]
            a=json.loads(w['receipt'])
            mutate(w,r,a,bad)
            w.update(receipt=json.dumps(a),before=json.dumps([r['priorDecision'],r['information']['decision']]),
                     decision=json.dumps(r['decision']))
            try:score(mode,c,bad,set())
            except AssertionError:rejected.append(mode+'/'+label)
            else:raise AssertionError((mode,label))
        fail('joint',lambda w,r,a,b:a.update(joint=[0.,1.,0.,0.]))
        fail('loan',lambda w,r,a,b:a['budget'].update(remaining=1),1)
        fail('off-policy',lambda w,r,a,b:a.update(probabilities=None))
        fail('future',lambda w,r,a,b:a.update(previous=b['windows'][9]['result']['decisionId']))
        fail('wait',lambda w,r,a,b:a.update(wait=-1))
        fail('negative cost',lambda w,r,a,b:a.update(price=-.4))
        fail('expired',lambda w,r,a,b:a.update(deadlineAt=10001))
        fail('identity',lambda w,r,a,b:w['saved']['config'].update(tenantId='other'))
        fail('law',lambda w,r,a,b:r['decision'].update(behaviorProbabilities=dict(s0=.5,s1=.5)))
        fail('earlier',lambda w,r,a,b:r['priorDecision']['predictions'].update(s0=.9))
        fail('late read',lambda w,r,a,b:r['information']['observation'].update(at=12001))
        fail('claim',lambda w,r,a,b:r['verdict'].update(netValue=1000))
        fail('fake label',lambda w,r,a,b:r['verdict'].update(goalAchieved=not r['verdict']['goalAchieved']))
        fail('double count',lambda w,r,a,b:w['result']['sources'].append(w['result']['decisionId']))
        fail('wrong action',lambda w,r,a,b:r['decision'].update(chosenModel='other'))
        fail('action draw',lambda w,r,a,b:r['decision']['context']['actionRandomization'].update(numerator=2**48))
        fail('unpaid',lambda w,r,a,b:r['information'].update(attempts=0))
        fail('corrupt binding',lambda w,r,a,b:w['saved']['operations']['records'][0].update(binding='x'))
        fail('effect erased',lambda w,r,a,b:w['saved']['operations']['records'][0].update(state='not-executed'))
        fail('duplicate attempt',lambda w,r,a,b:w['saved']['operations']['records'][0]['attempts'].append({}))
        fail('forecast',lambda w,r,a,b:a['predictedHits'].update(none=-1),32)
        fail('imputed',lambda w,r,a,b:w['result'].update(labels=[1,0]),33)
        fail('reordered',lambda w,r,a,b:a['ordered'].reverse(),34)
        fail('reset channel',lambda w,r,a,b:b['checkpoints'][0].update(offers=[-1.]))
        fail('weights',lambda w,r,a,b:b['checkpoints'][1]['weights'].__setitem__(0,1.))
        fail('switch weight',lambda w,r,a,b:a['comparison'].update(weight=.7),32)
        fail('switch anchor',lambda w,r,a,b:a['comparison'].update(anchor=[]),33)
        fail('switch shadow',lambda w,r,a,b:a['comparison'].update(shadow=[]),33)
        fail('switch odds',lambda w,r,a,b:b['checkpoints'][2].update(logOdds=10000))
        fail('counterfactual',lambda w,r,a,b:a['comparison'].update(proposal=-1),34)
        fail('cursor',lambda w,r,a,b:b['checkpoints'][2].update(cursor=95))
    assert len(set(rejected))==len(rejected)
    return rejected


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    f=HERE/'faults.json'
    if sys.argv[1:]==['--record']:
        with f.open('x') as g:json.dump(result,g,indent=2)
    else:assert not sys.argv[1:] and result==json.loads(f.read_bytes())
    print(len(result),'rejected')
