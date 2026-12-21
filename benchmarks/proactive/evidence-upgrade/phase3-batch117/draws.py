"""Post hoc action-grid integration on fixed public configurations.
Compare conditioning on the eight recorded actions with integrating all
training draws for both policies. Future revisions are fixed.
"""
from functools import lru_cache
from concurrent.futures import ProcessPoolExecutor
import gzip
import json
import sys
from verify import HERE,load_cases,step,project,initial,forecast,law,check,condition,KEEP
from temporal import G,CUT,best
from archive import TABLE

POW=[G**n for n in range(25)]
START=(0,0,-1,0,1,1,1,False)
BOUND={(n,w):40*w**w*(n-w)**(n-w) for n in range(1,25) for w in range(n+1)}
# Conditional same-label chance at gap d = (8^d + (+/-7)^d) / (2 * 8^d).
GAPS=[(8**d,7**d,(-7)**d) for d in range(25)]
NN=[n**n for n in range(25)]


def add(s,t,z):
    n,w,last,y,a,b,den,hit=s
    if not n:
        return 1,z,t,z,1,1,2,False
    d=t-last
    base,plus,minus=GAPS[d]
    a*=base+plus if z==y else base-plus
    b*=base+minus if z==y else base-minus
    den*=2*base
    n+=1
    w+=z
    active=hit or (a+b)*NN[n]>=den*BOUND[n,w]
    return n,w,t,z,a,b,den,active


def prob(s,t):
    n,w,last,y,a,b,_,hit=s
    if not hit:return (w+1)/(n+2)
    base,plus,minus=GAPS[t-last]
    scale=base*(a+b)
    return (scale+(a*plus+b*minus)*(1 if y else -1))/(2*scale)


def projected(m):
    # Binary64 factored project as specified by file-task-memory.ts. The
    # external six-by-six matrix summation can round a near tie differently.
    mass,wins,misses,w=m
    n=mass[0]+mass[2]+mass[4]
    y=mass[1]+mass[3]+mass[5]
    out=[]
    for i,same in enumerate((63/64,1/64,.5)):
        a=mass[2*i]*KEEP+n*(1-KEEP)/3
        b=mass[2*i+1]*KEEP+y*(1-KEEP)/3
        out.extend([a*same+b*(1-same),b*same+a*(1-same)])
    return tuple(out),wins,misses,w*KEEP+(1-KEEP)*.5


def training(bits,rows,case):
    valid=[]
    def walk(i,mass,models,reference,state,actual):
        if i==8:
            valid.append((mass,state))
            return
        raw=(i+1)/(i+2)
        x,y=[forecast(m)*raw for m in models]
        ref_scores=[forecast(m)*raw for m in reference]
        check([x,y],ref_scores)
        assert law(x,y)==law(*ref_scores)
        cut=int(law(x,y)[0]*G)
        j0=int(case['draws'][i][1]>=cut)
        if actual:
            assert cut==rows[i]['decision']['context']['actionDistribution']['thresholds']['s0']
            assert j0==int(rows[i]['decision']['chosenModel'][1])
        for j,d in enumerate((cut,G-cut)):
            z=bits[i][j]
            nxt=tuple(projected(condition(m,z) if j==k else m) for k,m in enumerate(models))
            ref=tuple(step(m,z if j==k else None) for k,m in enumerate(reference))
            updated=list(state)
            updated[j]=add(state[j],i,z)
            walk(i+1,mass*d,nxt,ref,tuple(updated),actual and j==j0)
    walk(0,1,(projected(initial),)*2,(project(initial),)*2,(START,START),True)
    assert len(valid)==256 and sum(m for m,s in valid)==POW[8]
    return valid


def path(case):
    bits=[tuple(int(0<=z<=1000) for z in v) for v in case['values']]
    recorded={}
    for name in ['first','learned','passive']:
        with gzip.open(HERE/'traces'/(case['key']+'-'+name+'.json.gz')) as f:
            rows=json.load(f)['state']['records']
        actual=[START,START]
        for t,r in enumerate(rows):
            j=int(r['decision']['chosenModel'][1])
            if t>=8:
                if t==8:recorded[name]=tuple(actual)
                p=[prob(a,t) for a in actual]
                check(r['priorDecision']['predictions'],dict(zip(('s0','s1'),p)))
                assert j==int(case['draws'][t][1]>=CUT[best(p)])
                if r['information']['attempts']:
                    assert t==8
                    k=int(r['information']['observation']['scope'][1])
                    assert k==1-best(p)
                    if j!=k:actual[k]=add(actual[k],t,bits[t][k])
            actual[j]=add(actual[j],t,bits[t][j])
    assert recorded['first']==recorded['learned']==recorded['passive']
    starts=training(bits,rows,case)
    # The environment supplies both outcomes, but an agent observes only
    # the chosen file plus a single non-duplicate paid read, if any.
    # If the files agree at every remaining date, both policies have
    # identical outcomes whatever their subsequent draws.
    end=max((t for t in range(9,24) if bits[t][0]!=bits[t][1]),default=8)
    @lru_cache(70000)
    def advance(s,j,t):return add(s,t,bits[t][j])
    @lru_cache(60000)
    def tail(a,b,t):
        cut=CUT[int(prob(b,t)>prob(a,t)+1e-12)]
        v=cut*bits[t][0]+(G-cut)*bits[t][1]
        if t==end:return v
        return (v*POW[end-t]+cut*tail(advance(a,0,t),b,t+1)
                +(G-cut)*tail(a,advance(b,1,t),t+1))
    def difference(state):
        if end==8:return 0
        preferred=best([prob(s,8) for s in state])
        cut=CUT[preferred]
        a,b=state
        aa,bb=add(a,8,bits[8][0]),add(b,8,bits[8][1])
        # Buying the nonpreferred file creates a distinct label only if
        # the action falls in the preferred interval. Other draws cancel.
        v=tail(aa,bb,9)
        if preferred==0:num=cut*(v-tail(aa,b,9))
        else:num=(G-cut)*(v-tail(a,bb,9))
        return num*POW[23-end]
    state=recorded['first']
    assert not any(s[-1] for s in state)
    first=difference(state)
    delta=probability=allDelta=allPaid=paths=0
    for mass,s in starts:
        if any(a[-1] for a in s):continue # first rule passes permanently
        num=mass*(first if s==state else difference(s))
        allPaid+=mass
        allDelta+=num
        if sum(a[1] for a in s)==0: # only positive bucket, wins cannot decrease
            paths+=1
            probability+=mass
            delta+=num
    tail.cache_clear()
    advance.cache_clear()
    assert 0<=probability<=allPaid<=POW[8] and max(abs(allDelta),abs(delta))<=15*POW[24]
    return dict(key=case['key'],cohort=case['cohort'],block=case['block'],
        trainingPaths=paths,trainingMass=str(probability),purchaseProbability=probability/POW[8],
        learnedNumerator=str(delta),learnedNet=(105*delta-4*probability*POW[16])/(10*POW[24]),
        firstNumerator=str(first),firstNet=(105*first-4*POW[16])/(10*POW[16]),
        allFirstNumerator=str(allDelta),allFirstMass=str(allPaid),allFirstReads=allPaid/POW[8],
        allFirstNet=(105*allDelta-4*allPaid*POW[16])/(10*POW[24]))


def evaluate():
    _,cases,_=load_cases()
    possible=[k for k,v in TABLE['cells'].items() if k.startswith('learned/') and
        v['blocks']>=2 and v['minimum']>0 and v['net']>0]
    assert possible==['learned/early/empty/other']
    with ProcessPoolExecutor(max_workers=6) as p:
        data=list(p.map(path,[c for c in cases if c['cohort'].startswith('timeout-')]))
    groups={}
    for k in sorted({r['cohort'] for r in data}):
        group=[r for r in data if r['cohort']==k]
        groups[k]={v:sum(r[v] for r in group) for v in ('purchaseProbability','firstNet','learnedNet','allFirstNet','allFirstReads')}
        groups[k]['leaveOutFirst']=[sum(r['firstNet'] for r in group if r['block']!=b) for b in range(5)]
        for field in ('allFirstNet','learnedNet'):
            groups[k]['leaveOut'+field[0].upper()+field[1:]]=[sum(r[field] for r in group if r['block']!=b) for b in range(5)]
    # A separate run restricted to all-miss histories, with unpruned
    # 16-step tails, was completed before expanding the training tree.
    preliminary=json.loads((HERE/'draws.json').read_bytes())
    for x,y in zip(preliminary['paths'],data,strict=True):
        assert all(y[k]==v for k,v in x.items())
    for k,g in preliminary['cohorts'].items():
        assert all(groups[k][v]==z for v,z in g.items())
    assert int(preliminary['denominators']['learned'])==POW[24]
    return dict(scope='Post hoc. firstNet holds training fixed. allFirstNet and learnedNet integrate all eight training actions. No CPU or wall costs. Differences relative to passive on the same files.',
        denominators=dict(first=str(POW[16]),learned=str(POW[24]),training=str(POW[8])),cohorts=groups,paths=data)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    data=evaluate()
    out=HERE/'integrated.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(data,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==data
    print(data['cohorts'])
