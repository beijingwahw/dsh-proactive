"""Diagnostic only. Evaluate both inspect targets at every possible time
on fixed exogenous files. Counterfactual labels stay in the scorer. Never
use this table for fitted parameters or policy selection on these cases.
"""
import gzip
import json
import sys
from sensitivity import prefer,update
from margin import bin_of,action_law
from verify import HERE,SCOPES,load_cases


def simulate(c,counts,at=-1,inspect=None,remember=True,respond=True):
    hits=[]
    choices=[]
    for t,(values,draws) in enumerate(zip(c['values'][8:],c['draws'][8:],strict=True)):
        k=prefer(*counts)
        if t==at and respond:
            k=inspect if 0<=values[inspect]<=1000 else 1-inspect
        j=int(draws[1]>=action_law(k)[0]*2**48)
        if t==at and remember and j!=inspect:
            counts=update(counts,inspect,bin_of(values[inspect]))
        counts=update(counts,j,bin_of(values[j]))
        choices.append(j)
        hits.append(int(0<=values[j]<=1000))
    return dict(choices=choices,hits=hits)


def evaluate(c,logs):
    def trace(a):
        with gzip.open(HERE/'traces'/(c['key']+'-'+a+'.json.gz')) as f:
            return json.load(f)['state']['records'][8:]
    def check(sim,a):
        row=logs['scores'][a]
        assert sim['choices']==row['choices']
        assert [i for i,v in enumerate(sim['hits']) if not v]==row['misses']
    def gain(a,b,start=0):
        return sum(a['hits'][start:])-sum(b['hits'][start:])
    active=trace('active')
    counts=tuple(tuple(x) for x in active[0]['priorDecision']['context']['temporalGoal']['counts'])
    passive=simulate(c,counts)
    check(passive,'passive')
    options=[]
    checked=[]
    for a,b in [('active','masked'),('immediate','omit'),('first',None)]:
        rows=active if a=='active' else trace(a)
        bought=[(t,SCOPES.index(r['information']['observation']['scope'])) for t,r in enumerate(rows) if r['information']['attempts']]
        assert len(bought)==1
        t,j=bought[0]
        check(simulate(c,counts,t,j,True,a!='first'),a)
        if b:check(simulate(c,counts,t,j,False),b)
        checked.append([t,j])
    for t in range(16):
        for j in range(2):
            full=simulate(c,counts,t,j)
            mask=simulate(c,counts,t,j,False)
            locked=simulate(c,counts,t,j,True,False)
            assert full['choices'][:t+1]==mask['choices'][:t+1]
            assert full['choices'][:t]==passive['choices'][:t]
            assert locked['choices'][:t+1]==passive['choices'][:t+1]
            now=full['hits'][t]-passive['hits'][t]
            later=gain(full,passive,t+1)
            memory=gain(full,mask,t+1)
            assert now>=0 and now+later==gain(full,passive)
            if full['choices'][t]==j:assert full==mask
            if full['choices'][t]==passive['choices'][t]:assert full==locked
            options.append(dict(at=t,scope=j,now=now,later=later,memory=memory,
                maskedLater=gain(mask,passive,t+1),locked=gain(locked,passive),
                net=10.5*(now+later)-.4,changed=full['choices'][t]!=passive['choices'][t],
                lostReference=passive['choices'][t] not in (j,full['choices'][t]),
                bothFailed=all(v>1000 for v in c['values'][8+t]),
                extra=j!=full['choices'][t],selected=[t,j]==checked[0]))
    chosen=next(o for o in options if o['selected'])
    for key,k in [('now','immediate'),('later','later'),('memory','learned')]:
        assert chosen[key]==logs['pairs']['active'][k]
    return dict(key=c['key'],choices=checked,options=options)


def run():
    _,cases,_=load_cases()
    logs=json.loads((HERE/'scores.json').read_bytes())['paths']
    assert [c['key'] for c in cases]==[r['key'] for r in logs]
    paths=[evaluate(c,r) for c,r in zip(cases,logs,strict=True)]
    def summary(options):
        def sign(k):
            return dict(positive=sum(o[k]>0 for o in options),negative=sum(o[k]<0 for o in options),
                zero=sum(o[k]==0 for o in options),total=sum(o[k] for o in options))
        return dict(count=len(options),**{k:sign(k) for k in ['now','later','memory','maskedLater','locked']},
            times={str(k):sum(o['at']==k for o in options) for k in range(16)},
            **{k:sum(o[k] for o in options) for k in ['changed','bothFailed','extra','lostReference']})
    opts=[o for p in paths for o in p['options']]
    selected=[o for o in opts if o['selected']]
    assert len(selected)==30 and len(opts)==960
    return dict(postHoc=True,fixedDraws=True,usesFullOutcomes=True,allOptions=summary(opts),
            chosen=summary(selected),bothFailed=summary([o for o in selected if o['bothFailed']]),
            positiveLaterAvailable=sum(any(o['later']>0 for o in p['options']) for p in paths),
            positiveLaterSameTime=sum(any(o['later']>0 and o['at']==p['choices'][0][0] for o in p['options']) for p in paths),
            paths=paths)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'decomposition.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result['chosen'],result['positiveLaterAvailable'],result['positiveLaterSameTime'])
