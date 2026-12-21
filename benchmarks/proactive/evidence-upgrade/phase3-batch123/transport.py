"""Local dependence sensitivity with explicit extremal couplings.
Condition on the saved marginal emissions, actor and continuation tables.
No robust guarantee for later decisions or for the distribution of files.
"""
import gzip
import json
import sys
from itertools import product
from margin import action_law,distribution,interpolate,move
from verify import HERE,SCOPES,load_cases,check

IDX=range(4)
PAIRS=list(product(IDX,repeat=2))
TOL=1e-12


def value(x,c):
    return sum(x[i][j]*c[i][j] for i,j in PAIRS)


def optimum(a,b,c):
    # Min-cost flow. Relax the complete residual graph including backward
    # edges so an earlier allocation can be undone by an augmenting path.
    assert min(*a,*b)>=0 and abs(sum(a)-sum(b))<=TOL
    x=[[0.]*4 for _ in IDX]
    def residual():
        for i,j in PAIRS:
            yield i,4+j,c[i][j]
            if x[i][j]>1e-14:yield 4+j,i,-c[i][j]
    def paths(sources):
        d=[0. if i in sources else float('inf') for i in range(8)]
        prev=[None]*8
        for _ in range(7):
            for i,j,w in residual():
                if d[j]>d[i]+w+1e-14:
                    d[j]=d[i]+w
                    prev[j]=i
        assert all(d[j]<=d[i]+w+TOL for i,j,w in residual())
        return d,prev
    supply,demand=list(a),list(b)
    for _ in range(100):
        left=[i for i in IDX if supply[i]>1e-14]
        right=[j+4 for j in IDX if demand[j]>1e-14]
        if not left or not right:break
        d,prev=paths(left)
        dest=min(right,key=d.__getitem__)
        amount=demand[dest-4]
        chain=[dest]
        while prev[chain[-1]] is not None:
            u=chain[-1]
            v=prev[u]
            assert v not in chain
            chain.append(v)
            if v>=4:amount=min(amount,x[u][v-4])
        src=chain[-1]
        assert src in left and d[src]==0
        amount=min(amount,supply[src])
        assert amount>0
        for v,u in zip(chain,chain[1:]):
            if u<4:x[u][v-4]+=amount
            else:x[v][u-4]-=amount
        supply[src]-=amount
        demand[dest-4]-=amount
    else:raise AssertionError('transport did not finish')
    d,_=paths(range(8))
    u=[-d[i] for i in IDX]
    v=[d[j+4] for j in IDX]
    # Primal feasibility, dual feasibility and matching objectives.
    assert all(x[i][j]>=-TOL and u[i]+v[j]<=c[i][j]+TOL for i,j in PAIRS)
    assert all(abs(sum(x[i])-a[i])<TOL and abs(sum(x[j][i] for j in IDX)-b[i])<TOL for i in IDX)
    dual=sum(a[i]*u[i]+b[i]*v[i] for i in IDX)
    assert abs(dual-value(x,c))<TOL
    return dict(mass=x,u=u,v=v,cost=value(x,c))


def bounds(a,b,c):
    lo=optimum(a,b,c)
    hi=optimum(a,b,[[-v for v in r] for r in c])
    independent=value([[p*q for q in b] for p in a],c)
    assert lo['cost']-TOL<=independent<=-hi['cost']+TOL
    return dict(lower=lo['cost'],upper=-hi['cost'],independent=independent,
                minProof=lo,negatedMaxProof=hi)


def evaluate(r):
    q=r['information']['decision']
    plan=q['context']['temporalPlan']
    z=r['priorDecision']['context']['temporalGoal']['posterior']
    a,b=[distribution(p,False) for p in z]
    h=plan['horizon']
    def matrix(inspect):
        def entry(i,j):
            k=(i,j)[inspect]
            best=inspect if k<2 else 1-inspect
            after=move(z,inspect,k,False)
            both=move(after,1-inspect,(j,i)[inspect],False)
            result=0.
            for action,w in enumerate(action_law(best)):
                belief=after if action==inspect else both
                future=interpolate(belief,h-1) if h>1 else 0.
                result+=w*(int((i,j)[action]<2)+future)
            return 10.5*(result-plan['wait'])-.4
        return [[entry(i,j) for j in IDX] for i in IDX]
    offers=[bounds(a,b,matrix(k)) for k in range(2)]
    for j,s in enumerate(SCOPES):
        check(offers[j]['independent'],q['context']['predictedGain']['inspect:'+s])
    bought=q['chosenModel']
    return dict(id=q['id'],remaining=h,purchase=None if bought=='none' else SCOPES.index(bought[8:]),
                offers=offers)


def run():
    # Known extremes, identical marginal success rates, opposite decisions.
    uniform=[.25]*4
    win=action_law(0)[0]-action_law(1)[0]
    c=[[10.5*win*int(i>=2 and j<2)-.4 for j in IDX] for i in IDX]
    test=bounds(uniform,uniform,c)
    check(test['lower'],-.4)
    check(test['upper'],10.5*win/2-.4)
    check(test['independent'],10.5*win/4-.4)
    # A cheapest-edge-only algorithm would spend the scarce first column
    # on the first row and pay 50 instead of rerouting it for cost 1.5.
    mass=[.5,.5,0.,0.]
    check(bounds(mass,mass,[[0,1,0,0],[2,100,0,0],[0]*4,[0]*4])['lower'],1.5)
    _,cases,_=load_cases()
    rows=[]
    for c in cases:
        with gzip.open(HERE/'traces'/(c['key']+'-active.json.gz')) as f:
            items=json.load(f)['state']['records'][8:]
        for r in items:
            if 'temporalPlan' in r['information']['decision']['context']:
                rows.append(evaluate(r))
    paid=[r['offers'][r['purchase']] for r in rows if r['purchase'] is not None]
    stats=dict(quotes=len(rows),paid=len(paid),
        signUnresolved=sum(o['lower']<0<o['upper'] for o in paid),
        anyTargetRobust=sum(max(o['lower'] for o in r['offers'])>TOL for r in rows),
        largestPaidLower=max(o['lower'] for o in paid),smallestPaidUpper=min(o['upper'] for o in paid))
    return dict(postHoc=True,currentCouplingOnly=True,fixedContinuation=True,returnGuarantee=False,
        summary=stats,example=test,windows=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=run()
    file=HERE/'transport.json'
    if sys.argv[1:]==['--record']:
        with file.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(file.read_bytes())==result
    print(result['summary'])
