"""Post-hoc action sensitivity. Fixed validated exogenous traces, training
choices and prices. Exact evaluation-draw integration up to floating error.
No time costs or claimed independent task samples.
"""
from collections import defaultdict
from functools import lru_cache
import gzip
import json
import sys

from margin import bin_of, posterior, select, action_law
from verify import HERE, SCOPES, load_cases


@lru_cache(100000)
def prefer(a,b):
    return select((posterior(a,len(a)==2),posterior(b,len(a)==2)))


@lru_cache(100000)
def increment(row,k):
    return tuple(n+(i==k) for i,n in enumerate(row))


def update(count,j,x):
    return tuple(increment(r,x) if i==j else r for i,r in enumerate(count))


def run(c,arm):
    trace=json.load(gzip.open(HERE/'traces'/(c['key']+'-'+arm+'.json.gz')))
    records=trace['state']['records']
    fixed=arm in ('frozen','static','reset')
    binary=arm=='binary'
    def encode(x):return int(x>1000) if binary else bin_of(x)
    start=((0,)*(2 if binary else 4),)*2
    for t in range(8):
        j=SCOPES.index(records[t]['decision']['chosenModel'])
        assert records[t]['verdict']['goalAchieved']==(c['values'][t][j]<=1000)
        start=update(start,j,encode(c['values'][t][j]))
    base=SCOPES.index(records[8]['decision']['context']['actionDistribution']['preferred'])
    if arm not in ('static','reset'):assert prefer(*start)==base
    if fixed:assert all(r['decision']['context']['actionDistribution']['preferred']==SCOPES[base] for r in records[8:])
    actual=start
    states={start:1.}
    returns=[]
    for t in range(8,24):
        row=records[t]
        pair=c['values'][t]
        bins=[encode(x) for x in pair]
        hits=[int(x<=1000) for x in pair]
        def move(s,j):
            if fixed:return s
            if arm=='first' and t==8 and j==base:
                s=update(s,1-j,bins[1-j])
            return update(s,1-j if arm=='shuffled' else j,bins[j])
        j=base if fixed else prefer(*actual)
        assert row['decision']['context']['actionDistribution']['preferred']==SCOPES[j]
        assert [row['decision']['behaviorProbabilities'][s] for s in SCOPES]==list(action_law(j))
        chosen=int(c['draws'][t][1]>=action_law(j)[0]*2**48)
        assert row['decision']['chosenModel']==SCOPES[chosen]
        assert row['verdict']['goalAchieved']==bool(hits[chosen])
        actual=move(actual,chosen)
        expected=0.
        after=defaultdict(float)
        for s,weight in states.items():
            j=base if fixed else prefer(*s)
            for k,p in enumerate(action_law(j)):
                after[move(s,k)]+=weight*p
                expected+=hits[k]*weight*p
        assert abs(sum(after.values())-1)<1e-10
        states=after
        returns.append(expected)
    return dict(hits=sum(returns),byWindow=returns,logicalNet=10.5*sum(returns)-35.2-.4*(arm=='first'))


def score():
    _,cases,_=load_cases()
    arms=['passive','first','binary','frozen','static','reset','shuffled']
    rows=[]
    for i,c in enumerate(cases):
        scores={a:run(c,a) for a in arms}
        assert abs(scores['passive']['byWindow'][0]-scores['first']['byWindow'][0])<1e-12
        rows.append(dict(key=c['key'],block=i//6,order=i%2,scores=scores))
    def summarize(cases):
        return {a:dict(hits=sum(t['scores'][a]['hits'] for t in cases),
                logicalNet=sum(t['scores'][a]['logicalNet'] for t in cases)) for a in arms}
    return dict(postHoc=True,conditionalOnTraining=True,fixedInputs=True,includesMachineTime=False,
        total=summarize(rows),orders=[summarize(rows[k::2]) for k in range(2)],
        omitBlock=[summarize([r for r in rows if r['block']!=i]) for i in range(5)],paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=score()
    path=HERE/'sensitivity.json'
    if sys.argv[1:]==['--record']:
        with path.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(result['total'])
