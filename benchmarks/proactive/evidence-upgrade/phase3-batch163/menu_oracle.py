"""Independent quadrature and exhaustive two-action minimax oracle."""
from pathlib import Path
from functools import lru_cache
from math import floor,fsum
from fractions import Fraction as F
import sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch161'))
from joint_oracle import compute,sampler,solve,start,base,sha,check,HI,LO,GRID
from grade import shuffle


def exhaustive(table):
    # Quantized credit differences are integers. Compare all potentially
    # improving mixtures by exact rational arithmetic, with no hull code.
    q=[tuple(floor(x[k]*10**6+.5) for k in ['direct','paired']) for x in table]
    d,p=map(max,zip(*q))
    losses=[(d-u,p-v) for u,v in q]
    pure=min(range(len(q)),key=lambda k:max(losses[k]))
    best=F(max(losses[pure]))
    left=right=pure
    mass=GRID
    pairs=[]
    if best:
        a=[i for i,(x,y) in enumerate(losses) if x<best and x<y]
        b=[i for i,(x,y) in enumerate(losses) if y<best and x>y]
        for i in a:
            x,y=losses[i]
            for j in b:
                u,v=losses[j]
                w=F(u-v,y-x+u-v)
                val=w*x+(1-w)*u
                if val<best:
                    best=val
                    pairs=[]
                if val==best and best<max(losses[pure]):
                    pairs.append((i,j,w))
    if pairs:
        # Prefer outer endpoints on a flat supporting face, then first
        # candidate at each endpoint (identical quantized coordinates).
        left,right,w=min(pairs,key=lambda r:(losses[r[0]][0],losses[r[1]][1],r[0],r[1]))
        mass=2*floor(w*GRID/2+F(1,2))
    probs=[((i==left)*mass+(i==right)*(GRID-mass))/GRID for i in range(len(q))]
    regrets=[fsum(w*x for w,x in zip(probs,col))/1e6 for col in zip(*losses)]
    assert max(regrets)<=float(best)/1e6+1e-10
    return dict(support=dict(left=left,right=right,cells=mass),probabilities=probs,
        regrets=regrets,continuous=float(best)/1e6,pure=pure,pureLoss=max(losses[pure])/1e6,
        direct=d/1e6,paired=p/1e6)


@lru_cache(maxsize=128)
def menu(d,p,offset):
    direct=solve(d,1,False,offset)
    paired=solve(p,1,False,offset)
    entry={tuple(x['actions']):x['now'] for x in paired['candidates']}
    table=[dict(actions=x['actions'],direct=x['now'],paired=entry[tuple(x['actions'])])
           for x in direct['candidates']]
    greedy=paired['candidates'][paired['chosen']]['actions']
    scores=[(v['direct']+v['paired'])/2 for v in table]
    return dict(table=table,envelope=exhaustive(table),direct=direct['chosen'],
        paired=next(i for i,z in enumerate(table) if z['actions']==greedy),
        average=next(i for i,x in enumerate(scores) if max(scores)-x<=1e-10),
        predictions=dict(direct=direct['forecasts'],paired=paired['forecasts']))


def draw(b,method,coin):
    e=b['envelope']
    probs=e['probabilities']
    if method=='behavior':
        probs=[(v+int(j==b['direct']))/2 for j,v in enumerate(probs)]
    elif method!='minimax':
        index=e['pure'] if method=='pure' else b[method]
        probs=[float(i==index) for i in range(len(probs))]
    assert all((x*GRID).is_integer() and x>=0 for x in probs) and fsum(probs)==1
    remain=coin
    for i,x in enumerate(probs):
        remain-=int(x*GRID)
        if remain<0:return dict(choice=i,probabilities=probs)
    raise AssertionError('missing draw')


def plan(states,mode,i,orders,spent,coin):
    n=len(states)
    phase='train' if i<32 else 'collect' if i<48 else 'test'
    offset=(i-32)%n
    masses=[s['allocation'] for s in states]
    direct=[s['direct'] for s in states]
    game=lottery=collection=design=selected=None
    if phase=='test':
        strategy={'shuffle':'minimax','train':'paired','myopic':'paired','static':'paired','reset':'paired'}.get(mode,mode)
        game=menu(tuple(map(tuple,direct)),tuple(map(tuple,masses)),offset)
        lottery=draw(game,strategy,coin)
        actions=game['table'][lottery['choice']]['actions']
        first=[x%2 for x in actions]
        selected=next((j for j,x in enumerate(actions) if x>=2),None)
        if strategy=='direct':masses=direct
        elif strategy!='paired':masses=[[(a+b)/2 for a,b in zip(u,v)] for u,v in zip(masses,direct)]
        probs=[0.]*(n+1)
        ordering=[[0.,0.] for _ in first]
        for x,mass in zip(game['table'],lottery['probabilities'],strict=True):
            probs[next((j+1 for j,a in enumerate(x['actions']) if a>=2),0)]+=mass
            for j,a in enumerate(x['actions']):ordering[j][a%2]+=mass
    else:
        ref=[base.forecast(base.cells,w) for w in direct]
        first=orders if i<32 else [int(q[1]>q[2]+1e-12) for q in ref]
        ordering=[[.5,.5] if i<32 else [1-x,x] for x in first]
        probs=[1]+[0]*n
        if phase=='collect':
            design=compute(states,first)
            greedy,selected,probs=sampler([x['moving'] for x in design],offset,coin)
            collection=dict(greedy=greedy,selected=selected,probabilities=probs)
    quotes=[base.quote(w,j) for w,j in zip(masses,first,strict=True)]
    return dict(version='regret-trial.v1',index=i,phase=phase,model=base.model,mode=mode,
        orders=orders,coin=coin,remaining=64-spent,quotes=quotes,design=design,collection=collection,
        menu=game,lottery=lottery,selected=selected,ordering=ordering,readProbabilities=probs)


def learn(states,mode,i,samples,p,history):
    if i>=48 and mode not in ('myopic','reset'):return states
    if i==32:history['base']=states
    if 32<=i<48:history.setdefault('events',[]).append(samples)
    out=base.advance(states,'myopic',i,samples)
    if i==47 and mode in ('train','shuffle'):
        alt=history['base'] if mode=='train' else shuffle(history['base'],history['events'])
        out=[dict(y,allocation=x['allocation']) for x,y in zip(alt,out,strict=True)]
    if i>=47 and mode in ('static','reset'):
        out=[dict(s,allocation=base.initial) for s in out]
    return out
