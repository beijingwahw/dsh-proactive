"""Post-hoc action sensitivity. Fixed validated exogenous traces, purchase timing,
all earlier draws and prices. Exact suffix-draw integration up to floating error.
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
    def rows(a):
        with gzip.open(HERE/'traces'/(c['key']+'-'+a+'.json.gz')) as f:
            return json.load(f)['state']['records']
    records=rows(arm)
    paid=[t for t,r in enumerate(records) if r['information']['attempts']]
    assert len(paid)<=1
    def counts(row):
        return tuple(tuple(z) for z in row['priorDecision']['context']['temporalGoal']['counts'])
    mask={'active':'masked','immediate':'omit','first':'passive'}[arm]
    alternatives={a:rows(a) for a in ('passive',mask,arm)}
    i=paid[0] if paid else 24
    for a,rs in alternatives.items():
        assert [t for t,r in enumerate(rs) if r['information']['attempts']]==([] if a=='passive' else paid)
        for u,v in zip(records[:i],rs[:i],strict=True):
            assert u['decision']['chosenModel']==v['decision']['chosenModel']
    if not paid:return dict(at=None,now=0.,later=0.,learning=0.,net=0.,memoryNet=0.,byWindow={})
    inspect=SCOPES.index(records[i]['information']['observation']['scope'])
    start=counts(records[i])
    def trajectory(a,rs):
        assert start==counts(rs[i])
        states={start:1.}
        actual=start
        expected=[]
        for t in range(i,24):
            row=rs[t]
            pair=c['values'][t]
            hits=[int(0<=x<=1000) for x in pair]
            bins=[bin_of(x) for x in pair]
            def law(s):
                if t==i and a not in ('first','passive'):
                    return inspect if hits[inspect] else 1-inspect
                return prefer(*s)
            def move(s,j):
                if t==i and a==arm and j!=inspect:s=update(s,inspect,bins[inspect])
                return update(s,j,bins[j])
            assert actual==counts(row)
            k=law(actual)
            assert row['decision']['context']['actionDistribution']['preferred']==SCOPES[k]
            assert [row['decision']['behaviorProbabilities'][x] for x in SCOPES]==list(action_law(k))
            chosen=int(c['draws'][t][1]>=action_law(k)[0]*2**48)
            assert row['decision']['chosenModel']==SCOPES[chosen]
            assert row['verdict']['goalAchieved']==bool(hits[chosen])
            actual=move(actual,chosen)
            total=0.
            after=defaultdict(float)
            for s,weight in states.items():
                for j,p in enumerate(action_law(law(s))):
                    after[move(s,j)]+=weight*p
                    total+=hits[j]*weight*p
            assert abs(sum(after.values())-1)<1e-10
            states=after
            expected.append(total)
        return expected
    curves={a:trajectory(a,rs) for a,rs in alternatives.items()}
    assert abs(curves[arm][0]-curves[mask][0])<1e-12
    now=curves[arm][0]-curves['passive'][0]
    later=sum(curves[arm][1:])-sum(curves['passive'][1:])
    learning=sum(curves[arm][1:])-sum(curves[mask][1:])
    assert now>=-1e-12
    return dict(at=i-8,now=now,later=later,learning=learning,net=10.5*(now+later)-.4,
                memoryNet=10.5*learning-.4*(mask=='passive'),byWindow=curves)


def score():
    _,cases,_=load_cases()
    arms=['active','immediate','first']
    rows=[]
    for i,c in enumerate(cases):
        scores={a:run(c,a) for a in arms}
        rows.append(dict(key=c['key'],block=i//6,order=i%2,scores=scores))
    def summarize(cases):
        return {a:{k:sum(t['scores'][a][k] for t in cases)
                    for k in ('now','later','learning','net','memoryNet')} for a in arms}
    return dict(postHoc=True,conditionalOnAllDrawsBeforeRead=True,fixedInputs=True,includesMachineTime=False,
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
