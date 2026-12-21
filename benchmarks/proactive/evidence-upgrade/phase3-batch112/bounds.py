"""Post-hoc fixed-file analysis, conditional only on actual training.
Integer cell counts integrate every evaluation action. If a quote is skipped
for speed, allow both buying and waiting there and propagate an interval.
The scoring file sequence is exogenous. This is not an OPE estimator.
"""
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path
import gzip
import json
import sys
from diagnostic import quote
from oracle import GRID, law, forecast, project, initial, step
from verify import HERE, SCOPES, load_cases

UNIT = 10*GRID**16


def path(case):
    truth = [tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    state = (project(initial),)*2
    history = ()
    with gzip.open(HERE/'traces'/(case['key']+'-diagnostic.json.gz')) as f:
        rows = json.load(f)['state']['records']
    for i in range(8):
        d = rows[i]['decision']
        a = SCOPES.index(d['chosenModel'])
        state = tuple(step(m,truth[i][j] if j==a else None) for j,m in enumerate(state))
        history = (*history[-3:],a)
    prices = unresolved = 0
    move = lru_cache(65536)(step)

    def split(i,s):
        change = (i+1)/(i+2)
        cut = int(GRID*law(*(change*forecast(m) for m in s))[0])
        return (cut,GRID-cut)

    # Expected hit count numerator in units of one cell among GRID**(24-i).
    def suffix(i,s):
        if i==24:
            return 0
        left,right = split(i,s)
        u,v = truth[i]
        x,y = s
        return ((left*u+right*v)*GRID**(23-i)
                +left*suffix(i+1,(move(x,u),move(y,None)))
                +right*suffix(i+1,(move(x,None),move(y,v))))

    def visit(i,s,recent,rare,actual):
        nonlocal prices,unresolved
        if i==24:
            return (0,0,0,0,0,0)
        cells = split(i,s)
        favored = int(cells[1]>cells[0])
        enabled = i<23 and recent==(favored,)*4
        choice = immediate = False
        # Solve the actual path and prefixes with at most one exploratory
        # deviation. Other eligible nodes get adversarial min/max choices.
        if enabled:
            if rare<=1 or actual:
                v = quote(s,((1,)*i,)*2,min(4,23-i),1-favored)
                immediate = v['gain']>1e-12
                prices += 1
                choice = v['gain']>v['wait']+1e-12
            else:
                choice = None
                unresolved += 1
        draw = int(case['draws'][i][1]>=cells[0])
        if actual:
            r = rows[i]
            assert cells[0]==r['decision']['context']['actionDistribution']['thresholds']['s0']
            assert r['decision']['chosenModel']==SCOPES[draw]
            assert choice==bool(r['information']['attempts'])
        baseline = lo = hi = first = option_lo = option_hi = 0
        for a,count in enumerate(cells):
            after = tuple(move(m,truth[i][j] if j==a else None) for j,m in enumerate(s))
            plain,l,h,early,dl,dh = visit(i+1,after,(*recent[-3:],a),rare+int(a!=favored),actual and not choice and a==draw)
            baseline += count*(truth[i][a]*GRID**(23-i)+plain)
            lo += count*l
            hi += count*h
            first += count*early
            option_lo += count*dl
            option_hi += count*dh
        if enabled:
            learned = tuple(move(m,truth[i][j]) for j,m in enumerate(s))
            # When actual action was the alternative, a paid read repeats
            # its label. Only the incumbent branch may change future actions.
            after = tuple(move(m,truth[i][j] if j==favored else None) for j,m in enumerate(s))
            diff = suffix(i+1,learned)-suffix(i+1,after)
            buy = 105*cells[favored]*diff-4*GRID**(24-i)
            first = buy
            # Additional contrast vs buying on positive gain without
            # reservation. They can agree, or the option can defer while
            # the unreserved policy buys. The reverse is impossible.
            if choice is None:
                option_lo = min(option_lo,0,lo-buy)
                option_hi = max(option_hi,0,hi-buy)
            elif choice:
                option_lo = option_hi = 0
            elif immediate:
                option_lo,option_hi = lo-buy,hi-buy
            if choice is None:
                lo,hi = min(lo,buy),max(hi,buy)
            elif choice:
                lo = hi = buy
        return baseline,lo,hi,first,option_lo,option_hi

    baseline,lo,hi,early,dl,dh = visit(8,state,history,0,True)
    assert lo<=hi
    move.cache_clear()
    quote.cache_clear()
    assert dl<=dh
    waited = [i-8 for i,r in enumerate(rows) if
              (v:=r['information']['decision']['context'].get('futureLabel')) and v['enabled'] and
              v['buyGain']>1e-12 and r['information']['attempts']==0]
    option = dict(key=case['key'],lower=dl/UNIT,upper=dh/UNIT,counts=[str(dl),str(dh)],waited=waited)
    return option,dict(key=case['key'],cohort=case['cohort'],prices=prices,unresolved=unresolved,
                passiveHits=baseline/GRID**16,lower=lo/UNIT,upper=hi/UNIT,first=early/UNIT,
                counts=[str(x) for x in (baseline,lo,hi,early)])


def evaluate():
    _,cases,_ = load_cases()
    with ProcessPoolExecutor(max_workers=4) as pool:
        options,paths = map(list,zip(*pool.map(path,[c for c in cases if c['cohort']=='timeout-x4'])))
    totals = [sum(int(r['counts'][i]) for r in paths) for i in range(4)]
    timing = dict(paths=options,lower=sum(int(o['counts'][0]) for o in options)/UNIT,
                  upper=sum(int(o['counts'][1]) for o in options)/UNIT,
                  contrast='option vs buy on first positive four-step net, excluding machine costs')
    return timing,dict(analysis='exploratory, all x4 paths conditional on training and fixed external files, no machine charges',
                denominators=['grid**16 hits','10*grid**16 lower, upper and first net over passive'],
                paths=paths,passiveHits=totals[0]/GRID**16,lower=totals[1]/UNIT,upper=totals[2]/UNIT,
                first=totals[3]/UNIT)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    timing,result=evaluate()
    for name,record in [('bounds',result),('timing',timing)]:
        out=HERE/(name+'.json')
        if sys.argv[1:]==['--record'] and not out.exists():
            with out.open('x') as f:
                json.dump(record,f,indent=2,allow_nan=False)
        else:
            assert sys.argv[1:] in ([],['--record']) and json.loads(out.read_bytes())==record
        print({k:v for k,v in record.items() if k!='paths'})
