"""Independent exhaustive oracle. Build a complete table for each individual
panel, then sum panels on the same latent assignments. No ranking labels,
target path or ground truth enter the extrema calculation.
"""
from score177 import HERE,trace,read,check,HI,LO,GRID,signal,counts,posterior,outcome
from itertools import product
from functools import lru_cache
import sys,json

@lru_cache(None)
def offer(c,first):
    q=posterior(c,False)['law']
    return 105*q[first+1]*(HI-LO)/GRID>4+1e-9

def transpose(z,k):return z if not k%2 else 2*(z%2)+z//2

def grade(r,keep=False):
    i,logger=r['source'],r['logger']
    tapes=[]
    options=[set(range(4)) for _ in range(32)]
    for k in range(4):
        log=trace(f'native/{i}-{k}-{logger}.json.gz')
        assert (log['source'],log['panel'],log['mode'])==(i,k,logger)
        tape=[]
        for j,day in enumerate(log['days']):
            p=json.loads(day['admission'])['plan']
            act=p['action']
            assert p['index']==j+64 and p['first']==act%2
            f=day['w']['fact']
            assert p['probabilities'][p['candidates'].index(act)]==1
            u=f['draw']
            allowed={z for z in range(4) if outcome(transpose(z,k),act,u)[0]==f}
            options[j]&=allowed
            tape.append((act,u,105*int(f['hit'])-22-4*int(act>=2)))
        tapes.append(tape)
    assert all(1<=len(o)<=2 for o in options)
    # On mandatory direct dates neither reward nor observation depends
    # on the hidden bit. Explicitly verify and quotient these duplicates.
    for j in range(0,32,2):
        for k,tape in enumerate(tapes):
            a,u,_=tape[j]
            assert a<2 and len({signal(outcome(transpose(z,k),a,u)[1]) for z in options[j]})==1
    assignments=[sorted(o) if j%2 else [min(o)] for j,o in enumerate(options)]
    assert r['ambiguous']==sum(len(o)>1 for o in assignments)
    size=2**r['ambiguous']
    combined=[0]*size
    for k,tape in enumerate(tapes):
        pre=trace(f'traces/{i}-{k}-random.json.gz')
        prefix=[signal(d['state']['samples'][0]) for d in pre['days']]
        def score(seq,j,delta):
            if j==32:
                yield delta
                return
            a,u,b=tape[j]
            first=a%2
            buy=j%2 and offer(counts(seq),first)
            result=[]
            for z in assignments[j]:
                _,obs,value=outcome(transpose(z,k),first+2*buy,u)
                result.append((signal(obs),value-b))
            if len(result)==2 and result[0]==result[1]:
                # Duplicate the entire ordered vector. Every assignment
                # still contributes once to the final independent scan.
                sym,v=result[0]
                tail=list(score(seq+[sym],j+1,delta+v))
                yield from tail
                yield from tail
            else:
                for sym,v in result:yield from score(seq+[sym],j+1,delta+v)
        combined=[x+y for x,y in zip(combined,score(prefix,0,0),strict=True)]
    assert len(combined)==size
    lo,hi=min(combined),max(combined)
    for name,bound in [('min',lo),('max',hi)]:
        e=r[name]
        assert e['delta']==bound
        index=0
        for z,o,j in zip(e['witness'],options,range(32),strict=True):
            assert z in o
            if j%2 and len(o)>1:index=index*2+sorted(o).index(z)
        assert combined[index]==bound
    if keep:return combined,assignments
    return dict(source=i,logger=logger,assignments=size,interval=[lo/10,hi/10],
        minCount=combined.count(lo),maxCount=combined.count(hi))

def main():
    input=read(HERE/'inputs.json')
    n=len(input['eligible'])
    raw=read(HERE/'envelope.json')
    modes=['never','prudent','support']
    assert [(r['source'],r['logger']) for r in raw]==list(product(range(n),modes))
    results=[grade(r) for r in raw]
    # Validation against withheld trajectories only after all ranges close.
    actual=read(HERE/'result.json')
    previous=read(HERE/'projection-report.json')['directions']
    for r in results:
        vals=[g['metrics'] for g in actual['groups'] if g['source']==r['source']]
        x=round(sum(t['support']['logical']-t[r['logger']]['logical'] for t in vals),5)
        assert r['interval'][0]<=x<=r['interval'][1]
        if r['logger']=='support':assert r['interval']==[0,0]
        r['actual']=x
    totals={}
    for m in modes[:2]:
        rows=[r for r in results if r['logger']==m]
        lo,hi=[round(sum(r['interval'][j] for r in rows),4) for j in (0,1)]
        prev=previous[m+' to support']['logicalDifference']
        assert prev[0]<=lo<=hi<=prev[1]
        totals[m]=dict(bounds=[lo,hi],observed=round(sum(r['actual'] for r in rows),4),
                       reduction=1-(hi-lo)/(prev[1]-prev[0]) if prev[1]>prev[0] else None)
    report=dict(unit='logical',postHoc=True,rows=results,totals=totals,assignments=sum(r['assignments'] for r in results))
    print('Exhaustive table sizes',report['assignments'],totals)
    path=HERE/'envelope-report.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(report,f,indent=2)
    else:
        assert not sys.argv[1:]
        check(read(path),report)

if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
