"""Post hoc draw sensitivity. Fix realized histories through purchase admission
and all exogenous revisions. Integrate the purchase draw AND every later
draw. Raw counts are exact on the sampler's 48-bit grid. No policy sees
these future labels. This does not integrate training or purchase timing.
"""
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
import gzip
import json
import sys
from verify import HERE, SCOPES, load_cases
from oracle import initial, forecast, project, law, step, GRID


def compute(args):
    case, prior_result = args
    key=case['key']
    assert key==prior_result['key']
    def load(arm):
        with gzip.open(HERE/'traces'/(key+'-'+arm+'.json.gz')) as f:
            return json.load(f)['state']['records']
    rows=load('responsive')
    static=load('static')
    labels=[tuple(int(0<=v<=1000) for v in pair) for pair in case['values']]
    purchase,=prior_result['purchase']
    assert 8<=purchase<24 and rows[purchase]['information']['attempts']==1
    target=SCOPES.index(rows[purchase]['information']['observation']['scope'])
    move=lru_cache(65536)(step)
    states=(project(initial),)*2
    for i,row in enumerate(rows[:purchase]):
        a=SCOPES.index(row['decision']['chosenModel'])
        states=tuple(move(m,labels[i][k] if k==a else None) for k,m in enumerate(states))
    den=GRID**(24-purchase)
    def split(i,models):
        change=(i+1)/(i+2)
        cut=int(GRID*law(*(change*forecast(x) for x in models))[0])
        return cut, GRID-cut

    def after(i,models,a):
        return tuple(move(m,labels[i][k] if k==a else None) for k,m in enumerate(models))

    @lru_cache(65536)
    def passive(i,models):
        if i==24:
            return 0
        return sum(w*(labels[i][j]*GRID**(23-i)+passive(i+1,after(i,models,j)))
                   for j,w in enumerate(split(i,models)))

    def audit(i,blind,extra,age,full,shadow):
        if i==24 or age>4 or full<shadow:
            return passive(i,blind)
        seen=(blind[0],extra) if target else (extra,blind[1])
        cells=split(i,seen)
        if full==shadow and cells[target]<split(i,blind)[target]:
            cells=split(i,blind)
        total=0
        for j,w in enumerate(cells):
            hit=labels[i][j]
            x,y=full,shadow
            if j==target:
                p,q=forecast(extra),forecast(blind[target])
                x*=p if hit else 1-p
                y*=q if hit else 1-q
            total+=w*(hit*GRID**(23-i)+audit(i+1,after(i,blind,j),
                    move(extra,hit if j==target else None),age+1,x,y))
        return total

    i=purchase
    unit=den//GRID
    before=split(i,states)
    # The observed file is either certainly valid or certainly invalid.
    # The unobserved one has a strictly interior probability of success.
    best=target if labels[i][target] else 1-target
    cut=GRID*(1 if best else 19)//20
    paid=cut, GRID-cut
    for name,cells in [('priorDecision',before),('decision',paid)]:
        assert rows[i][name]['context']['actionDistribution']['thresholds']['s0']==cells[0]
    current=sum((paid[j]-before[j])*labels[i][j]*unit for j in (0,1))
    assert current>=0
    full=tuple(move(m,y) for m,y in zip(states,labels[i]))
    counts=dict.fromkeys(('responsive','masked','retained','locked','passive'),0)
    for j in (0,1):
        blind=after(i,states,j)
        control=passive(i+1,blind)
        complete=control if j==target else passive(i+1,full)
        filtered=control if j==target else audit(i+1,blind,full[target],1,1.,1.)
        for name,suffix in zip(counts,(filtered,control,complete,filtered,control)):
            cells=before if name in ('locked','passive') else paid
            counts[name]+=cells[j]*(labels[i][j]*unit+suffix)
            # Independent check against the full forward tree, conditioned
            # on the factual action at purchase. No alternate-draw shortcut.
            if name!='passive' and j==int(case['draws'][i][1]>=cells[0]):
                nums=prior_result['counts'][name]
                assert len(nums)==23-i
                assert suffix==sum(int(v)*GRID**(22-i-k) for k,v in enumerate(nums))
    assert counts['passive']==passive(i,states)
    law0=static[8]['decision']['behaviorProbabilities']
    assert all(r['decision']['behaviorProbabilities']==law0 for r in static[8:])
    const=[int(GRID*law0[s]) for s in SCOPES]
    fixed=sum(const[k]*pair[k]*unit for pair in labels[i:] for k in (0,1))
    prefix=sum(int(x['verdict']['goalAchieved'])-int(y['verdict']['goalAchieved'])
               for x,y in zip(rows[8:i],static[8:i]))
    v=counts['responsive']
    branch=counts['masked']-counts['passive']-current
    label=v-counts['masked']
    assert v-counts['passive']==current+branch+label
    move.cache_clear()
    passive.cache_clear()
    return dict(key=key,cohort=case['cohort'],purchase=i,denominator=str(den),
        numerator={k:str(n) for k,n in counts.items()},staticSuffix=str(fixed),prefixDeltaStatic=prefix,
        hits=dict(current=current/den,actionFeedback=branch/den,label=label/den,
                  versusPassive=(v-counts['passive'])/den,versusLocked=(v-counts['locked'])/den,
                  versusRetained=(v-counts['retained'])/den,versusStatic=prefix+(v-fixed)/den))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('assertions required')
    _,cases,_=load_cases()
    earlier=json.loads((HERE/'sensitivity.json').read_bytes())['paths']
    with ProcessPoolExecutor(max_workers=3) as pool:
        paths=list(pool.map(compute,zip(cases,earlier,strict=True)))
    groups={}
    for cohort in sorted({p['cohort'] for p in paths}):
        subset=[p['hits'] for p in paths if p['cohort']==cohort]
        hits={k:sum(p[k] for p in subset) for k in subset[0]}
        groups[cohort]=dict(hits=hits,logicalNet={k:10.5*hits[k]-.4*len(subset)
                                           for k in ('versusStatic','versusPassive')})
    result=dict(classification='post hoc. Fixed exogenous files, actual histories and purchase admission. Integrate current and future draws only. No hardware costs.',
                cohorts=groups,paths=paths)
    path=HERE/'purchase-draws.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==result
    print(groups)
