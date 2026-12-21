"""Condition on each controller's actual training history. Integrate all
post-training action draws on the fixed, exogenous file sequence without
purchasing new evidence. Equal-reward suffixes can be summed analytically."""
import gzip
import json
import sys
from functools import lru_cache
from verify import HERE, SCOPES, load_cases
from oracle import GRID, KEEP, forecast, experts, step, law


def integrate(case,kind,rows):
    assert all(not r['information']['attempts'] for r in rows)
    facts=[tuple(int(0<=v<=1000) for v in pair) for pair in case['values'][8:]]
    for f,r in zip(facts,rows):
        assert all(r['verdict']['changed'].values())
        assert tuple(r['verdict']['accepted'][s] for s in SCOPES)==f
    last=max((i for i,f in enumerate(facts) if f[0]!=f[1]),default=-1)
    sums=[0]*16
    for i in range(last+1,16):
        sums[i]=facts[i][0]*GRID**(i+1)
    def read(x):
        if kind=='passive':
            return tuple(x['mass']),x['successes'],x['failures'],x['weight']
        if kind=='pooled':
            return (),x['successes'],x['failures'],1.
        return tuple(x),0,0,.5
    def pred(x):
        if kind=='pooled':
            return (1+x[1])/(2+x[1]+x[2])
        return forecast(x) if kind=='passive' else experts(x)[1]

    @lru_cache(maxsize=32768)
    def move(x,y):
        m,a,b,w=x
        if kind=='pooled':
            return (),a+int(y==1),b+int(y==0),w
        if y is not None:
            if kind=='passive':
                flat,dynamic=experts(x)
                s=w*(flat if y else 1-flat)
                f=(1-w)*(dynamic if y else 1-dynamic)
                w=s/(s+f)
                a,b=a+y,b+1-y
            den=m[y]+m[2+y]+m[4+y]
            m=tuple(v/den if k%2==y else 0. for k,v in enumerate(m))
        same0=(m[0]+m[2]+m[4])*(1-KEEP)/3
        same1=(m[1]+m[3]+m[5])*(1-KEEP)/3
        vals=[]
        for j,p in ((0,63/64),(2,1/64),(4,.5)):
            l=m[j]*KEEP+same0
            r=m[j+1]*KEEP+same1
            vals.extend((l*p+r*(1-p),r*p+l*(1-p)))
        return tuple(vals),a,b,w*KEEP+(1-KEEP)*.5

    def visit(i,x,y,count,factual):
        rate=(i+9)/(i+10)
        p=(rate*pred(x),rate*pred(y))
        cut=int(law(*p)[0]*GRID)
        draw=case['draws'][i+8][1]
        if factual:
            d=rows[i]['decision']
            assert d['predictions']==dict(zip(SCOPES,p))
            assert cut==d['context']['actionDistribution']['thresholds']['s0']
            assert d['chosenModel']==SCOPES[int(draw>=cut)]
        for act,cells in enumerate((cut,GRID-cut)):
            weight=count*cells
            sums[i]+=weight*facts[i][act]
            if i==last:
                continue
            u=facts[i][0] if not act else None
            v=facts[i][1] if act else None
            if factual and kind!='pooled':
                assert move(x,u)==step(x,u,kind=='passive')
                assert move(y,v)==step(y,v,kind=='passive')
            visit(i+1,move(x,u),move(y,v),weight,factual and act==int(draw>=cut))
    static=kind in ('static','static-switch')
    if static:
        scores=rows[0]['decision']['predictions']
        c=int(law(*(scores[s] for s in SCOPES))[0]*GRID)
        for i,(a,b) in enumerate(facts):
            assert scores==rows[i]['decision']['predictions']
            assert c==rows[i]['decision']['context']['actionDistribution']['thresholds']['s0']
            sums[i]=(c*a+(GRID-c)*b)*GRID**i
    elif last>=0:
        roots=rows[0]['priorDecision']['context']['conditionalEvidence']['arms']
        visit(0,*(read(roots[s]) for s in SCOPES),1,True)
    move.cache_clear()
    assert all(0<=n<=GRID**i for i,n in enumerate(sums,1))
    total=sum(n*GRID**(15-i) for i,n in enumerate(sums))
    return dict(numerator=str(total),hits=total/GRID**16,explicitPrefixes=0 if static else 2**(last+1))


def evaluate():
    spec,cases,_=load_cases()
    paths=[]
    names=('passive','switching','pooled','static','static-switch')
    for case in cases:
        estimates={}
        for k in names:
            with gzip.open(HERE/'traces'/(case['key']+'-'+k+'.json.gz')) as f:
                rows=json.load(f)['state']['records'][8:]
            estimates[k]=integrate(case,k,rows)
        paths.append(dict(key=case['key'],cohort=case['cohort'],arms=estimates))
    cohorts={}
    for cohort in sorted({c['cohort'] for c in cases}):
        rows=[r for r in paths if r['cohort']==cohort]
        cohorts[cohort]={k:sum(int(r['arms'][k]['numerator']) for r in rows)/GRID**16 for k in names}
    return dict(classification='fixed realized training trajectories, no purchases or counterfactual timing costs',
                denominatorPower=16*48,cohorts=cohorts,paths=paths)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('enable assertions')
    d=evaluate()
    path=HERE/'sensitivity.json'
    if sys.argv[1:]==['--record']:
        with path.open('x') as f:
            json.dump(d,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(path.read_bytes())==d
    print(d['cohorts'])
