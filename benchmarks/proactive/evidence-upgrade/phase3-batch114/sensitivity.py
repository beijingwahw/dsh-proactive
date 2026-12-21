"""Fixed-purchase mechanism test. Integrate all later draws. Both filters
continue learning the actions taken on their branch, even after retirement.
Only the independent evaluator can read both exogenous future files.
"""
import sys
import gzip
import json
from functools import lru_cache
from verify import HERE, SCOPES, load_cases
from oracle import forecast, initial, step, project, GRID, law

NAMES = ('responsive','retained','masked','locked')


def integrate(case,rows,purchase,arm):
    truth = [tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    target = SCOPES.index(rows[purchase]['information']['observation']['scope'])
    action = SCOPES.index(rows[purchase]['decision']['chosenModel'])
    dual = target!=action and arm not in ('retained','masked')
    assert all(not r['information']['attempts'] for r in rows[purchase+1:])
    if purchase==23:
        return []
    move = lru_cache(65536)(step)
    masses = (project(initial),)*2
    for i,r in enumerate(rows[:purchase+1]):
        chosen = SCOPES.index(r['decision']['chosenModel'])
        if i==purchase:
            shadow = move(masses[target],None)
        masses = tuple(move(s,truth[i][j] if j==chosen or
                       (j==target and i==purchase and arm!='masked') else None)
                       for j,s in enumerate(masses))
    counts = [0]*(23-purchase)
    def visit(i,states,omit,a,b,retired,cells,factual):
        age = i-purchase
        change = (i+1)/(i+2)
        scores = [change*forecast(m) for m in states]
        if dual:
            factualP,otherP = forecast(states[target]),forecast(omit)
            alternate = scores.copy()
            alternate[target] = change*otherP
            loses = law(*scores)[target]<law(*alternate)[target]
            if retired or age>4 or (a<=b and loses):
                scores = alternate
        cut = int(GRID*law(*scores)[0])
        actual = int(case['draws'][i][1]>=cut)
        if factual:
            d = rows[i]['decision']
            assert d['predictions']==dict(zip(SCOPES,scores))
            assert d['context']['actionDistribution']['thresholds']['s0']==cut
            assert d['chosenModel']==SCOPES[actual]
        x,y = truth[i]
        counts[age-1] += cells*(cut*x+(GRID-cut)*y)
        if i==23:
            return
        for j,w in enumerate((cut,GRID-cut)):
            new = tuple(move(s,truth[i][k] if j==k else None) for k,s in enumerate(states))
            alt,left,right,stop = omit,a,b,retired
            if dual:
                value = truth[i][target] if j==target else None
                alt = move(omit,value)
                if age<=4 and value is not None:
                    left *= factualP if value else 1-factualP
                    right *= otherP if value else 1-otherP
                    if left<right:
                        stop = True
            visit(i+1,new,alt,left,right,stop,cells*w,factual and j==actual)
    visit(purchase+1,masses,shadow,1.,1.,False,1,True)
    move.cache_clear()
    return counts


def evaluate():
    _,cases,_=load_cases()
    paths=[]
    for case in cases:
        counts={}
        for name in NAMES:
            with gzip.open(HERE/'traces'/(case['key']+'-'+name+'.json.gz')) as f:
                rows=json.load(f)['state']['records']
            purchases=[i for i,r in enumerate(rows) if r['information']['attempts']]
            if not counts:
                first=purchases
            assert purchases==first and len(purchases)<=1
            counts[name]=integrate(case,rows,purchases[0],name) if purchases else []
        delta={}
        for key in NAMES:
            values=[(u-v)/GRID**j for j,(u,v) in enumerate(zip(counts['responsive'],counts[key]),1)]
            delta[key]=dict(nextFour=sum(values[:4]),later=sum(values[4:]),all=sum(values))
        paths.append(dict(key=case['key'],cohort=case['cohort'],purchase=first,delta=delta,
                          counts={k:list(map(str,c)) for k,c in counts.items()}))
    groups={}
    for cohort in sorted({p['cohort'] for p in paths}):
        subset=[p for p in paths if p['cohort']==cohort]
        groups[cohort]={k:sum(p['delta'][k]['all'] for p in subset) for k in NAMES}
    return dict(interpretation='responsive minus each arm in expected hits, fixed purchase and purchase-window actions, no timing charges',
                denominator='2**(48*j) at successor j starting from 1',cohorts=groups,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    result=evaluate()
    out=HERE/'sensitivity.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==result
    print(result['cohorts'])