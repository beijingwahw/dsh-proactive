"""Offline interventions on exogenous revisions. One choice, then three free windows.
Use the same action tapes and only branch-visible observations to update the filter.
"""
import sys,gzip,json
from math import fsum
from pathlib import Path
from load import load
from policy import HERE,native,four,check

def advance(worlds,state,weights,ref,c,start,side):
    state=state.copy()  # step replaces states and probabilities
    path=[]
    for i in range(start,start+4):
        read=side is not None and i==start
        pref=four.first(four.old.predictor(worlds,weights),ref)
        role=side if read else pref
        y=[0<=x<=1000 for x in c['values'][i]]
        labels,row=native.fit.observe(y,role,read,c['draws'][i][1])
        path.append(row)
        _,weights=four.step(worlds,state,labels)
    return path,state,weights

def stats(rows):
    def mse(k):return fsum((x[k]-x['real'])**2 for x in rows)/len(rows)
    return dict(n=len(rows),mean=fsum(x['real'] for x in rows)/len(rows),mse=mse('mean'),
        zeroMse=fsum(x['real']**2 for x in rows)/len(rows),
        belowFloor=sum(x['real']<x['floor']-1e-9 for x in rows),
        worstGap=min(x['real']-x['floor'] for x in rows))

def grade():
    data,spec,digest=load()
    scores=json.loads((HERE/'scores.json').read_bytes())
    assert scores['inputs']==digest
    worlds=four.old.states(False)
    events=[]
    for case,row in zip(data['cases'],scores['paths'],strict=True):
        assert case['key']==row['key']
        with gzip.open(HERE/'traces'/(case['key']+'-full.json.gz')) as f:t=json.load(f)
        first=t['checkpoints'][0]
        state,weights=first['retention'],first['weights']
        ref=four.first(first['anchor'])
        for i in range(32,96,4):
            a=json.loads(t['windows'][i]['receipt'])['acquisition']
            branches=[advance(worlds,state,weights,ref,case,i,k) for k in [None,0,1]]
            path,state,weights=branches[a['choice']]
            assert path==[x[:4] for x in row['scores']['full']['path'][i:i+4]]
            if (i+4)%32==0:check(state,t['checkpoints'][(i+4)//32-1]['retention'])
            def total(branch):return sum(z[3] for z in branch[0])
            def unpaid(branch):return sum(z[3] for z in branch[0][1:])
            outcomes=[dict(mean=opt['net'],floor=a['stress']['floor'][k],
                real=(105*(total(branch)-total(branches[0]))-4)/10,
                later=unpaid(branch)-unpaid(branches[0]))
                for k,(opt,branch) in enumerate(zip(a['forecast']['options'],branches[1:],strict=True))]
            means=[x['mean'] for x in outcomes]
            winners=[j+1 for j,v in enumerate(means) if v>1e-10 and max(means)-v<=1e-10]
            pooled=0 if not winners else winners[int(len(winners)==2 and a['draw']>=2**47)]
            events.append(dict(key=row['key'],source=row['source'],start=i,actual=a['choice'],
                pooled=pooled,options=outcomes))
    def observation(e,k):
        return e['options'][e[k]-1] if e[k] else {'real':0,'later':0}
    reads=[observation(e,'actual') for e in events if e['actual']]
    changed=[e for e in events if e['actual']!=e['pooled']]
    return dict(blocks=len(events),options=stats([v for e in events for v in e['options']]),
        purchased=stats(reads) if reads else None,changed=len(changed),
        redirects=sum(bool(e['actual'] and e['pooled']) for e in changed),
        selectedNet=fsum(x['real'] for x in reads),selectedLater=sum(x['later'] for x in reads),
        localDifference={k:fsum(observation(e,'actual')[k]-observation(e,'pooled')[k] for e in changed)
            for k in ['real','later']},policyReturnIdentifiableFromLoggedProbabilities=False,events=events)

if __name__=='__main__':
    result=grade()
    print({k:v for k,v in result.items() if k!='events'})
    path=HERE/'forks.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(path.read_bytes()),result)
