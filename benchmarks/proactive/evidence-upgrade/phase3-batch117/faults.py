"""Paired forgeries change the admission copy as well as the checkpoint."""
from copy import deepcopy
import gzip
import json
from verify import HERE, load_cases, score


def run():
    spec,cases,_=load_cases()
    for case in cases:
        with gzip.open(HERE/'traces'/(case['key']+'-learned.json.gz')) as f:
            source=json.load(f)
        records=source['state']['records']
        i=next((t for t,r in enumerate(records) if r['information']['attempts'] and
                r['information']['observation']['scope']!=r['decision']['chosenModel']),None)
        if i is not None:
            break
    assert i is not None
    score(spec,case,'learned',source)
    j=int(records[i]['information']['observation']['scope'][1])
    print('witness',case['key'],i,j)
    def reject(name,x,t=i):
        row=x['state']['records'][t]
        x['receipts'][t]=dict(admission=json.dumps([row['priorDecision'],row['information']['decision']]),
                              action=json.dumps(row['decision']))
        try:
            score(spec,case,'learned',x)
        except AssertionError:
            print('rejected',name)
        else:
            raise AssertionError(name)

    for k in ('n','wins','lastLabel','lastTick','stayLikelihood','flipLikelihood','e',
              'peak','first','active','pooled','temporal','forecast','threshold','mode','tick','sources','preferred'):
        trace=deepcopy(source)
        nextrow=trace['state']['records'][i+1]
        for key in ('priorDecision','decision'):
            g=nextrow[key]['context']['temporalGoal']
            target=g if k in g else g['arms'][j]
            original=target[k]
            if k=='sources':
                assert original[-2]==records[i]['information']['decision']['id']
                original.pop(-2)
            elif k=='mode': target[k]='dynamic'
            elif k=='preferred': target[k]='s0' if original=='s1' else 's1'
            elif k=='active': target[k]=not original
            elif k.endswith('Likelihood'): target[k]*=1.1
            elif k=='lastLabel':target[k]=1-original
            elif k=='first':target[k]=None if original is not None else 0
            else:target[k]+=1
        reject(k,trace,i+1)
    for k in ['samples','blocks','net forecast','minimum','bucket','swapped','digest','variant','wrong target',
              'reason','kind','stage','clock','version','claim','horizon','remaining','cost','consumer','unlock','terminal',
              'propensity','forged quote','omitted candidate','policy version','cross version','time travel',
              'fake goal','net','action reference','altered draw','response','changed bytes','invented label',
              'learner count','attempt reuse','cpu budget','time budget','prior score','action score','read score',
              'action probability','inspection time','phantom parent','future source']:
        x=deepcopy(source)
        state=x['state']
        row=state['records'][i]
        p,q,a=row['priorDecision'],row['information']['decision'],row['decision']
        plan=q['context']['temporalPlan']
        archive=plan['archive']
        cell=archive['cells'][j]
        if k in ['samples','blocks','net forecast','minimum']:cell['net' if k=='net forecast' else k]+=1
        elif k=='bucket':cell['key']=archive['cells'][1-j]['key']
        elif k=='swapped':archive['cells'].reverse()
        elif k=='digest':archive['digest']='0'*64
        elif k=='variant':archive['variant']='shifted'
        elif k=='wrong target':archive['target']='one-step'
        elif k=='reason':archive['reason']='support'
        elif k=='kind':archive['kind']='apart'
        elif k=='stage':archive['stage']='late'
        elif k=='clock':
            for d in [p,a]:d['context']['temporalGoal']['archiveClock']=False
        elif k=='version':archive['version']='archived-returns.v2'
        elif k=='claim':plan['returnBoundClaimed']=True
        elif k=='horizon':plan['horizon']-=1
        elif k=='remaining':plan['remainingTasks']+=1
        elif k=='cost':q['context']['quotedCost']=0
        elif k=='consumer':plan['consumer']='action-only-feedback.v1'
        elif k=='unlock':plan['currentActionLocked']=False
        elif k=='terminal':plan['terminal']=True
        elif k=='propensity':q['behaviorProbabilities']=dict.fromkeys(q['candidates'],1/3)
        elif k=='forged quote':q['context']['predictedGain'][q['chosenModel']]+=.2
        elif k=='omitted candidate':q['candidates'].pop()
        elif k=='policy version':p['policyVersion']=a['policyVersion']=p['policyVersion']+'/no-read.v1'
        elif k=='cross version':q['policyVersion']=q['policyVersion'].replace('archived-value','archived-shift')
        elif k=='time travel':p['at']=a['at']
        elif k=='fake goal':row['verdict']['goalAchieved']=not row['verdict']['goalAchieved']
        elif k=='net':row['verdict']['netValue']+=10
        elif k=='action reference':a['context']['actionLawSource']=a['id']
        elif k=='altered draw':a['context']['actionRandomization']['numerator']+=1
        elif k=='response':a['context']['response']['redirected']=True
        elif k=='changed bytes':row['information']['observation']['bytes']=row['baseline']['s'+str(j)]
        elif k=='invented label':state['learner']['plasticity']['learner']['calibrator']['iso']['history'].append({'p':.5,'y':1})
        elif k=='learner count':state['learner']['conditionalMemory']['arms']['s0']['successes']+=1
        elif k=='attempt reuse':
            ops=state['operations']['records']
            ops[-1]['attempts'][0]['id']=ops[0]['attempts'][0]['id']
        elif k=='cpu budget':x['meters'][-1]['user']+=31000000
        elif k=='time budget':x['meters'][-1]['wall']+=61000
        elif k=='prior score':p['predictions']['s0']+=.1
        elif k=='action score':a['predictions']['s0']+=.1
        elif k=='read score':q['predictions']['none']+=.1
        elif k=='action probability':a['behaviorProbabilities']=None
        elif k=='inspection time':row['information']['observation']['at']+=1
        elif k=='phantom parent':q['context']['parentDecisionId']=a['id']
        elif k=='future source':p['context']['temporalGoal']['sources'][0]=records[-1]['decision']['id']
        else:raise AssertionError(k)
        reject(k,x)


if __name__=='__main__':
    if not __debug__: raise RuntimeError('enable assertions')
    run()
