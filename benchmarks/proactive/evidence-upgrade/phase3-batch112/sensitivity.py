"""Conditional fixed-path diagnostic, not off-policy evaluation.
Hold purchases and current actions fixed. Integrate every subsequent action
draw by counting integer cells. No data from these paths enters the agent.
"""
from functools import lru_cache
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases, check
from oracle import initial, project, step, law, forecast, GRID


def tail(case,rows,index,informed):
    # Start before training and independently apply only observable labels.
    facts = [tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    @lru_cache(maxsize=65536)
    def move(s,y):
        return step(s,y)
    states = [project(initial)]*2
    for i,r in enumerate(rows[:index+1]):
        a = SCOPES.index(r['decision']['chosenModel'])
        q = r['information'].get('observation')
        assert (q is not None)==(i==index)
        assert all(r['verdict']['changed'].values())
        states = [move(s,facts[i][j] if j==a or (informed and q and q['scope']==SCOPES[j]) else None)
                  for j,s in enumerate(states)]
    assert all(not r['information']['attempts'] for r in rows[index+1:])
    n = 23-index
    sums = [0]*n

    def visit(depth,x,y,weight,factual):
        i = index+1+depth
        change = (i+1)/(i+2)
        predictions = (change*forecast(x),change*forecast(y))
        cut = int(GRID*law(*predictions)[0])
        u,v = facts[i]
        sums[depth] += weight*(cut*u+(GRID-cut)*v)
        chosen = int(case['draws'][i][1]>=cut)
        if factual:
            d = rows[i]['decision']
            check(d['predictions'],dict(zip(SCOPES,predictions)))
            assert d['context']['actionDistribution']['thresholds']['s0']==cut
            assert d['chosenModel']==SCOPES[chosen]
        if depth+1<n:
            visit(depth+1,move(x,u),move(y,None),weight*cut,factual and not chosen)
            visit(depth+1,move(x,None),move(y,v),weight*(GRID-cut),factual and chosen)
    visit(0,*states,1,True)
    move.cache_clear()
    return sums


def evaluate():
    spec,cases,_ = load_cases()
    paths = []
    for c in cases:
        a,b = [json.load(gzip.open(HERE/'traces'/(c['key']+'-'+k+'.json.gz')))['state']['records']
               for k in ('diagnostic','masked')]
        paid = [i for i,r in enumerate(a) if r['information']['attempts']]
        assert paid==[i for i,r in enumerate(b) if r['information']['attempts']]
        assert len(paid)<=1
        nums = []
        if paid:
            i, = paid
            assert a[i]['decision']['chosenModel']==b[i]['decision']['chosenModel']
            assert a[i]['information']['observation']['scope']==b[i]['information']['observation']['scope']
            left = tail(c,a,i,True)
            right = tail(c,b,i,False)
            nums = [x-y for x,y in zip(left,right)]
        delta = [v/GRID**j for j,v in enumerate(nums,1)]
        paths.append(dict(key=c['key'],cohort=c['cohort'],index=paid,counts=list(map(str,nums)),
                          nextFour=sum(delta[:4]),remainder=sum(delta),net=10.5*sum(delta)-.4*len(paid)))
    groups = {}
    for name in sorted({p['cohort'] for p in paths}):
        rows=[p for p in paths if p['cohort']==name]
        groups[name]={k:sum(r[k] for r in rows) for k in ('nextFour','remainder','net')}
    return dict(conditionalOn='fixed revisions, training, read time and current action, excluding hardware costs',
                denominator='2**(48*j) at successor j starting from 1',cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    path=HERE/'sensitivity.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(result['cohorts'])
