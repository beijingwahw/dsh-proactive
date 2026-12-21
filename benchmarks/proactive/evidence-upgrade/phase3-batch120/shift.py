"""Offline-only timing diagnostics, without access to the policy's test answers
during fitting. Prefixes before the first read are shared with the passive arm.
Ablate the association of training outcomes with their original paths.
"""
import gzip
import json
import sys
from collections import Counter
from itertools import product
from verify import HERE,GRID,SCOPES,load_cases,weights,check,CELLS

def table(shift):
    rows=json.loads((HERE/'paid.json').read_bytes())
    values=[r['hit'] for r in rows]
    pooled=(1+sum(values))/(len(values)+2)
    out=[]
    for k in CELLS:
        ix=[i for i,x in enumerate(rows) if x['cell']==k]
        count=sum(values[(i+shift)%len(values)] for i in ix)
        out.append((count+4*pooled)/(len(ix)+4))
    return out

def schedule(paths,scores):
    source=weights()['table']
    den=sum(r['weight'] for r in source)
    wait=[0.]
    for h in range(15):
        wait.append(sum(r['weight']*max(wait[-1],10.5*p-.4)
                        for p,r in zip(scores,source))/den)
    chosen=[]
    for path in paths:
        best=next((w for w in path['windows'] if
            10.5*min(scores[w['index']],w['upper'])-.4>wait[23-w['i']]+1e-12),None)
        chosen.append(best)
    return chosen

def summary(chosen):
    return dict(unspent=sum(t is None for t in chosen),hits=sum(t['hit'] for t in chosen if t),
        purchases=sum(t is not None for t in chosen),
        expected=sum(t['possible'] for t in chosen if t)*(19*GRID//20-GRID//20)/GRID)

def inspect():
    _,cases,_=load_cases()
    records=json.loads((HERE/'scores.json').read_bytes())['paths']
    paths=[]
    mid=(19*GRID//20-GRID//20)/GRID
    for swapped in (False,True):
        for case in cases:
            key=case['key']
            folder=HERE/('mirror' if swapped else 'traces')
            score=next(r['pairs'] for r in records if r['key']==key and r['swapped']==swapped)
            ref=json.load(gzip.open(folder/(key+'-passive.json.gz')))['state']['records']
            windows=[]
            for i in range(8,24):
                p=ref[i]['priorDecision']
                prev=ref[i-1]
                j=max(SCOPES,key=p['behaviorProbabilities'].get)
                alt=SCOPES[1-SCOPES.index(j)]
                cell=('stay' if prev['decision']['chosenModel']==j else 'switch')+('-hit' if prev['verdict']['goalAchieved'] else '-miss')
                x=case['values'][i][::-1] if swapped else case['values'][i]
                y=[int(0<=v<=1000) for v in x]
                possible=y[SCOPES.index(alt)]-y[SCOPES.index(j)]==1
                u=case['draws'][i][1]
                hit=int(possible and GRID//20<=u<19*GRID//20)
                a,b=p['predictions'][j],p['predictions'][alt]
                windows.append(dict(i=i,cell=cell,index=CELLS.index(cell),hit=hit,possible=possible,
                    upper=mid*min(b,1-a),independent=mid*(1-a)*b))
            paths.append(dict(key=key,block=case['block'],swapped=swapped,score=score,windows=windows))
    outcomes=[]
    for shift in range(weights()['n']):
        values=table(shift)
        selected=schedule(paths,values)
        if shift<=1:
            arm='learned' if shift==0 else 'permuted'
            check(values,[r[arm] for r in weights()['table']])
            for p,t in zip(paths,selected):
                s=p['score'][arm]
                assert s['at']==([] if t is None else [t['i']-8])
                assert s['immediate']==(0 if t is None else t['hit'])
        outcomes.append(summary(selected))
    stats={}
    flat=[w for p in paths for w in p['windows']]
    for k in CELLS+['all']:
        sub=[w for w in flat if k=='all' or w['cell']==k]
        estimates={k:table(s) for k,s in [('learned',0),('permuted',1)]}
        errors={}
        for name in ['learned','permuted','independent']:
            forecasts=[w[name] if name=='independent' else min(w['upper'],estimates[name][w['index']]) for w in sub]
            errors[name]=dict(mean=sum(forecasts)/len(sub),
                brier=sum((x-w['hit'])**2 for x,w in zip(forecasts,sub))/len(sub))
        stats[k]=dict(n=len(sub),hits=sum(w['hit'] for w in sub),possible=sum(w['possible'] for w in sub),predictions=errors)
    chosen={}
    for arm in ('learned','permuted','guard','lottery'):
        positions=[p['windows'][p['score'][arm]['at'][0]] if p['score'][arm]['at'] else None for p in paths]
        chosen[arm]=summary(positions)
        assert chosen[arm]['hits']==sum(p['score'][arm]['immediate'] for p in paths)
    # Integrate randomized purchase times exactly conditional on passive
    # trajectories. Both orders use a common read tape, not independent draws.
    mass=Counter({0:1.})
    for a,b in zip(paths[:15],paths[15:]):
        assert a['key']==b['key']
        reach=1.;hits=Counter()
        for j in range(16):
            hazard=(GRID//(17-j))/GRID
            hits[a['windows'][j]['hit']+b['windows'][j]['hit']]+=reach*hazard
            reach*=1-hazard
        hits[0]+=reach
        nxt=Counter()
        for n,p in mass.items():
            for m,q in hits.items():nxt[n+m]+=p*q
        mass=nxt
    check(sum(mass.values()),1.)
    target=chosen['learned']['hits']
    return dict(offlineOnly=True,stats=stats,schedules=chosen,
        rotations=dict(count=len(outcomes),strictlyMore=sum(x['hits']>target for x in outcomes),
            equal=sum(x['hits']==target for x in outcomes),histogram={str(k):v for k,v in Counter(x['hits'] for x in outcomes).items()}),
        randomTiming=dict(mean=sum(n*p for n,p in mass.items()),
            probabilityOfAtLeastLearnedHits=sum(p for n,p in mass.items() if n>=target),
            conditionalOn='fixed passive histories and action draws, shared time draws for paired orders'),
        caveat='Diagnostic only, no model selection. Cyclic shifts are dependent. Hindsight labels never trained the policy.')

if __name__=='__main__':
    if not __debug__:raise RuntimeError('assertions required')
    data=inspect()
    path=HERE/'shift.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:json.dump(data,f,indent=2)
    else:assert json.loads(path.read_bytes())==data
    print(data['rotations'],data['randomTiming'])
