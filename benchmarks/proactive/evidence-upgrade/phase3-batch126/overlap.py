"""Rebuild sharp one-step bounds without labels for the other role, then
test each interval against held-out truth. No population inference.
"""
import gzip,json,sys
from itertools import product
from math import fsum
from verify import HERE,HI,GRID,load,check


def weights(ws):
    s=fsum(ws)
    q=fsum(v*v for v in ws)
    return dict(weightSum=s,squaredWeightSum=q,maxWeight=max(ws,default=0.),ess=s*s/q if q else 0.)


def audit():
    inputs,_=load()
    archived=json.loads((HERE/'overlap.json').read_bytes())
    records=json.loads((HERE/'scores.json').read_bytes())['paths']
    all_weights=[]
    totals=[]
    for c,p,a in zip(inputs['cases'],records,archived,strict=True):
        assert c['key']==a['key']==p['key']
        key=c['key']
        with gzip.open(HERE/'traces'/(key+'-blend.json.gz')) as f:t=json.load(f)
        ws=[]
        entries=[]
        full=0
        for i in range(32,96):
            if i%4==0:continue
            s=p['scores']
            choice,paid,taken,hit,_,_=s['blend']['path'][i]
            baseline=s['anchor']['path'][i][0]
            if choice==baseline:continue
            assert not paid
            w=t['windows'][i]
            native=w['saved']['records'][0]
            d=native['decision']
            assert d['chosenModel']=='s'+str(taken)
            assert native['verdict']['goalAchieved'] is bool(hit)
            observed=d['behaviorProbabilities'][d['chosenModel']]
            assert observed==(HI if taken==choice else GRID-HI)/GRID
            weight=(HI if taken==baseline else GRID-HI)/(GRID*observed)
            ws.append(weight)
            def delta(y):
                return ((HI*y[choice]+(GRID-HI)*y[baseline])-(HI*y[baseline]+(GRID-HI)*y[choice]))/GRID
            supported=[delta(y) for y in product((0,1),repeat=2) if y[taken]==hit]
            actual=delta([int(0<=v<=1000) for v in c['values'][i]])
            assert actual in supported
            full+=actual
            entries.append(dict(task=native['task']['id'],decisionId=d['id'],selected=d['chosenModel'],
                weight=weight,lower=min(supported),upper=max(supported)))
        lower=fsum(e['lower'] for e in entries)
        upper=fsum(e['upper'] for e in entries)
        check(a['report'],dict(version='paired-change-audit.v1',target='blend-minus-anchor-on-changed-unpaid-windows',
            policyReturnIdentifiable=False,scope='conditional-current-draw-on-logged-history',
            assumption='fixed exogenous revisions, same costs and valid execution for either role',
            cases=len(entries),missing=0,events=entries,lower=lower,upper=upper,
            logicalNet=[10.5*lower,10.5*upper],**weights(ws)))
        totals.append(dict(key=key,lower=lower,upper=upper,actual=full,n=len(ws),**weights(ws)))
        all_weights+=ws
    lower,upper,actual=[fsum(row[k] for row in totals) for k in ('lower','upper','actual')]
    assert lower<=actual<=upper
    summary=dict(eligible=len(all_weights),rare=sum(w>1 for w in all_weights),actual=actual,lower=lower,upper=upper,
        logical=[lower*10.5,upper*10.5],**weights(all_weights))
    print(summary)
    return dict(conditionalOnly=True,pooled=summary,paths=totals)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=audit()
    dest=HERE/'bounds.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(dest.read_bytes())==out
