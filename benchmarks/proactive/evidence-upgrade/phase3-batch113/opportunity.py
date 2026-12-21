"""Ex post opportunity diagnostic on fixed public x4 files.
Relax only purchase timing. Upper bound gives the scheduler the entire future
file sequence, but not the random draws. No future labels go to the controller.
"""
from functools import lru_cache
from concurrent.futures import ProcessPoolExecutor
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases
from oracle import initial, forecast, project, law, step, GRID

DEN = GRID**16


def compute(case):
    labels = [tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    with gzip.open(HERE/'traces'/(case['key']+'-passive.json.gz')) as f:
        rows = json.load(f)['state']['records']
    states = (project(initial),)*2
    recent = ()
    move = lru_cache(32768)(step)
    for i,row in enumerate(rows[:8]):
        a = SCOPES.index(row['decision']['chosenModel'])
        states = tuple(move(m,labels[i][k] if k==a else None) for k,m in enumerate(states))
        recent = (*recent[-3:],a)

    def split(i,models):
        change = (i+1)/(i+2)
        p,q = (change*forecast(x) for x in models)
        cut = int(GRID*law(p,q)[0])
        return (cut,GRID-cut)

    def after(i,models,a):
        return tuple(move(m,labels[i][k] if k==a else None) for k,m in enumerate(models))

    @lru_cache(32768)
    def passive(i,models):
        if i==24:
            return 0
        return sum(w*(labels[i][j]*GRID**(23-i)+passive(i+1,after(i,models,j)))
                   for j,w in enumerate(split(i,models)))

    # The only difference between the two filters is in the target.
    # After retirement the no-read continuation on the actual branch is exact.
    def audited(i,blind,extra,t,age,full,shadow):
        if i==24 or age>4 or full<shadow:
            return passive(i,blind)
        seen = (blind[0],extra) if t else (extra,blind[1])
        cells = split(i,seen)
        if full==shadow and cells[t]<split(i,blind)[t]:
            cells = split(i,blind)
        v = 0
        for j,w in enumerate(cells):
            hit = labels[i][j]
            x,y = full,shadow
            if j==t:
                p,q = forecast(extra),forecast(blind[t])
                x*=p if hit else 1-p
                y*=q if hit else 1-q
            v += w*(hit*GRID**(23-i)+audited(i+1,after(i,blind,j),
                    move(extra,hit if j==t else None),t,age+1,x,y))
        return v

    def visit(i,models,history,factual):
        if i>=23:
            return [0]*5
        cells = split(i,models)
        chosen = int(case['draws'][i][1]>=cells[0])
        if factual:
            assert rows[i]['decision']['context']['actionDistribution']['thresholds']['s0']==cells[0]
            assert rows[i]['decision']['chosenModel']==SCOPES[chosen]
        result = [0]*5
        for j,w in enumerate(cells):
            child = visit(i+1,after(i,models,j),(*history[-3:],j),factual and j==chosen)
            for k,u in enumerate(child):
                result[k]+=w*u
        incumbent = int(cells[1]>cells[0])
        if history==(incumbent,)*4:
            result[0]=GRID**(24-i)
            t=1-incumbent
            blind=after(i,models,incumbent)
            seen=tuple(move(m,y) for m,y in zip(models,labels[i]))
            untreated=passive(i+1,blind)
            paid=(passive(i+1,seen),audited(i+1,blind,seen[t],t,1,1.,1.))
            for k,v in enumerate(paid):
                # Only when the other action was executed is the label extra.
                buy=105*cells[incumbent]*(v-untreated)-4*GRID**(24-i)
                result[1+k]=buy
                result[3+k]=max(buy,result[3+k])
        return result

    nums=visit(8,states,recent,True)
    assert all(nums[k+2]>=max(0,nums[k]) for k in (1,2))
    base=passive(8,states)
    move.cache_clear()
    passive.cache_clear()
    return dict(key=case['key'],passiveHits=base/DEN,eligible=nums[0]/DEN,
                retainedFirst=nums[1]/(10*DEN),auditedFirst=nums[2]/(10*DEN),
                retainedCeiling=nums[3]/(10*DEN),auditedCeiling=nums[4]/(10*DEN),
                counts=list(map(str,[base,*nums])))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    _,cases,_=load_cases()
    with ProcessPoolExecutor(max_workers=2) as pool:
        paths=list(pool.map(compute,[c for c in cases if c['cohort']=='timeout-x4']))
    totals={k:sum(p[k] for p in paths) for k in paths[0] if k not in ('key','counts')}
    result=dict(classification='post hoc, fixed files, realized training, exogenous revisions, no machine costs',
        units='first and ceiling are incremental work credits vs passive. Eligible sums probabilities over paths.',
        counts='passive hits, eligible, first retained, first audited, ceiling retained, ceiling audited. First two divide by GRID**16, others by 10*GRID**16.',
        totals=totals,paths=paths)
    path=HERE/'opportunity.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(totals)