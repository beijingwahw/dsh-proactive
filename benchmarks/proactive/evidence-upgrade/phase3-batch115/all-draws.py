"""Post hoc sensitivity for fixed exogenous files. Enumerate all training draws
and propagate evaluation occupancies on the integer action grid, recomputing
purchase timing at each history. The prior draw never affects the action law.
No simulation of wall time or CPU. Do not treat the supplied files as IID.
"""
import gzip
import json
import sys
from collections import defaultdict
from functools import lru_cache
from verify import HERE, SCOPES, load_cases
from joint import START, add, both, value, best, GRID, weights
from oracle import initial, step, project, forecast, law

TOTAL=GRID**24
ARMS=('joint','passive','masked','locked','short','independent','static')


def train(case,labels,rows):
    # The trained static arm ranks once from the projected training posterior.
    distribution=defaultdict(int)
    def walk(i,models,counts,w,factual):
        scores=[forecast(m)*((i+1)/(i+2)) for m in models]
        current=law(*scores)
        if i==8:
            distribution[(counts,int(current[1]>.5))]+=w
            return
        cut=int(current[0]*GRID)
        chosen=int(case['draws'][i][1]>=cut)
        if factual:
            assert rows[i]['decision']['chosenModel']==SCOPES[chosen]
            assert rows[i]['decision']['context']['actionDistribution']['thresholds']['s0']==cut
        for j,p in enumerate((cut,GRID-cut)):
            post=tuple(move(m,labels[i][k] if j==k else None) for k,m in enumerate(models))
            walk(i+1,post,add(counts,j,labels[i][j]),w*p,factual and j==chosen)
    move=lru_cache(None)(step)
    walk(0,(project(initial),)*2,START,1,True)
    assert sum(distribution.values())==GRID**8
    move.cache_clear()
    return distribution


@lru_cache(None)
def inspect(arm,s,h):
    if arm in ('passive','static'):
        return -1
    return value(s,min(h,5) if arm=='short' else h,arm=='independent')[3]-1


def integrate(case,labels,arm,training):
    with gzip.open(HERE/'traces'/(case['key']+'-'+arm+'.json.gz')) as stream:
        rows=json.load(stream)['state']['records']
    # Each state holds counts, a static preference when applicable, and
    # the time of purchase. No conditional expectation is rounded to a float.
    dist=defaultdict(int)
    for (s,b),w in training.items():
        dist[s,b if arm=='static' else -1,-1]+=w
    actual=START
    for i,row in enumerate(rows[:8]):
        j=SCOPES.index(row['decision']['chosenModel'])
        actual=add(actual,j,labels[i][j])
    incumbent=SCOPES.index(rows[8]['decision']['context']['actionDistribution']['preferred']) if arm=='static' else -1
    factual=(actual,incumbent,-1)
    reads=hits=instant=0
    at=[0]*16
    for i in range(8,24):
        x,y=labels[i]
        r=rows[i]
        bucket=defaultdict(int)
        mass=0
        assert factual in dist
        next_fact=None
        for state,w in dist.items():
            s,b,t=state
            target=-1 if t>=0 else inspect(arm,s,24-i)
            q=best(s) if b<0 else b
            if target>=0:
                reads+=w*GRID**(24-i)
                at[i-8]+=w*GRID**(24-i)
                t=i
                if arm!='locked':
                    before=int(weights(q)[0]*GRID)
                    q=target if labels[i][target] else 1-target
                    delta=(int(weights(q)[0]*GRID)-before)*(x-y)
                    assert delta>=0
                    instant+=w*delta*GRID**(23-i)
            cut=int(weights(q)[0]*GRID)
            choice=int(case['draws'][i][1]>=cut)
            if state==factual:
                assert r['decision']['chosenModel']==SCOPES[choice]
                assert r['decision']['context']['actionDistribution']['thresholds']['s0']==cut
                assert r['information']['decision']['chosenModel']==('none' if target<0 else 'inspect:'+SCOPES[target])
            for j,d in enumerate((cut,GRID-cut)):
                nxt=both(s,x,y) if target>=0 and j!=target and arm!='masked' else add(s,j,labels[i][j])
                bucket[nxt,b,t]+=w*d
                mass+=w*d*labels[i][j]
                if state==factual and choice==j:
                    next_fact=nxt,b,t
        dist,factual=bucket,next_fact
        assert sum(dist.values())==GRID**(i+1)
        hits+=mass*GRID**(23-i)
    assert reads==sum(at)<=TOTAL
    return dict(hits=hits,reads=reads,instant=instant,at=at)


def counts(d):
    return {k:str(v) if isinstance(v,int) else list(map(str,v)) for k,v in d.items()}


def describe(row):
    res={}
    for arm,stats in row.items():
        hits,reads=stats['hits'],stats['reads']
        res[arm]=dict(hits=hits/TOTAL,reads=reads/TOTAL,logicalNet=(105*hits-4*reads)/(10*TOTAL)-35.2)
    a,b,c=(row[k] for k in ('joint','masked','passive'))
    assert a['reads']==b['reads']==row['locked']['reads'] and a['instant']==b['instant']
    return dict(arms=res,current=a['instant']/TOTAL,feedback=(b['hits']-c['hits']-a['instant'])/TOTAL,
                label=(a['hits']-b['hits'])/TOTAL)


def evaluate():
    _,cases,_=load_cases()
    paths=[]
    groups={}
    for case in cases:
        labels=[tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
        with gzip.open(HERE/'traces'/(case['key']+'-joint.json.gz')) as f:
            rows=json.load(f)['state']['records']
        training=train(case,labels,rows)
        results={a:integrate(case,labels,a,training) for a in ARMS}
        paths.append(dict(key=case['key'],cohort=case['cohort'],**describe(results),
                          numerators={a:counts(d) for a,d in results.items()}))
    for name in sorted({p['cohort'] for p in paths}):
        batch=[p for p in paths if p['cohort']==name]
        group={a:{k:sum(p['arms'][a][k] for p in batch) for k in ('hits','reads','logicalNet')} for a in ARMS}
        groups[name]=dict(arms=group,**{k:sum(p[k] for p in batch) for k in ('current','feedback','label')},
                          versus={a:group['joint']['logicalNet']-group[a]['logicalNet'] for a in ARMS})
        print(name,groups[name]['versus'],flush=True)
    return dict(classification='post hoc full-grid sensitivity, fixed files, all training and evaluation action draws, no hardware costs',
                denominator=str(TOTAL),cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'all-draws.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==result
