"""Integrate over hidden outcomes and the three native draw intervals.
The estimate for later decisions is a posterior predictive cross moment.
All functions assume the fitted stationary hazard, confirmed by refitting.
"""
from math import fsum
from reference import old,prior,MODEL
from functools import lru_cache
H,L=old.H,old.L
W=prior['cells']
N=len(W)
UNIFORM=[1/N]*N
assert prior['hazard']==0 and N==102
truth=[(0,0),(0,1),(1,0),(1,1)]

def subset(chosen,outcome):
    return sum(1<<i for i,y in enumerate(truth) if y[chosen]==outcome)

def transpose(mask):
    return sum(1<<truth.index((y,x)) for i,(x,y) in enumerate(truth) if (1<<i)&mask)

def posterior(m,mask):
    w=[a*p for a,p in zip(m,likelihood[mask])]
    norm=fsum(w)
    return [x/norm for x in w]

def distribution(m):
    return [fsum(a*p for a,p in zip(m,w)) for w in zip(*W)]

def rank(q):return int(q[1]>q[2]+1e-12)

likelihood={mask:[fsum(p for i,p in enumerate(cell) if mask&(1<<i)) for cell in W] for mask in range(1,16)}
future=[[3*(H*likelihood[subset(k,1)][j]+(1-H)*likelihood[subset(1-k,1)][j])
         for j in range(N)] for k in range(2)]

@lru_cache(None)
def groups(first,paid):
    # Group by the actual observation tuple, never by latent state.
    rows={}
    for z,y in enumerate(truth):
        for coin,p in [(0,L),(L,H-L),(H,1-H)]:
            chosen=first if coin<(L if paid and not y[first] else H) else 1-first
            key=(chosen,y[chosen],y[first] if paid else None)
            row=rows.setdefault(key,[0.]*4)
            row[z]+=p
    return rows

def options(m,mode,q,preferred):
    locked=mode in ['frozen','static','reset']
    def scores(mask):
        post=posterior(m,mask)
        return [fsum(p*v for p,v in zip(post,col)) for col in future]
    cache={}
    def pred(mask):
        if mask not in cache:cache[mask]=scores(mask)
        return cache[mask]
    out=[]
    for query in (-1,0,1):
        first=preferred if query==-1 else query
        branches=[]
        delayed=[]
        for (k,y,extra),rates in groups(first,query!=-1).items():
            probability=fsum(x*p for x,p in zip(q,rates))
            mask=sum(1<<i for i,x in enumerate(rates) if x)
            vals=pred(mask)
            used=subset(k,y) if mode=='masked' else mask
            def choose(x):
                l,r=pred(x)
                return int(r>l+1e-12)
            pick=preferred if locked else choose(used)
            gain=(vals[pick]+vals[choose(transpose(mask))])/2 if mode=='shuffle' else vals[pick]
            delayed.append(probability*gain)
            branches.append(dict(chosen=k,mask=mask,p=probability,hit=y,rank=pick,scores=vals))
        branches.sort(key=lambda x:(x['chosen'],x['mask']))
        assert abs(fsum(v['p'] for v in branches)-1)<1e-12
        now=fsum(b['hit']*b['p'] for b in branches)
        later=fsum(delayed)
        cost=.4*int(query!=-1)
        out.append(dict(query=query,branches=branches,now=now,later=later,cost=cost,net=10.5*(now+later)-8.8-cost))
    gap=out[2]['net']-out[1]['net']
    best=int(gap>1e-10)
    assert abs(out[1]['now']-out[2]['now'])<=2**-47
    return dict(options=out,best=best,tie=abs(gap)<=1e-10,gain=out[1+best]['net']-out[0]['net'])

def decision(m,i,c,mode,series,prev,last):
    p=distribution(m)
    k=rank(p)
    train=i<32
    offer=not train and i%4==0
    coin=c['coins'][(i-32)//4] if offer else None
    plan=options(m,mode,p,k) if offer else None
    parts=[16]
    if offer:
        if mode=='free':parts=[16,0,0]
        elif plan['gain']<=1e-10:parts=[12,2,2]
        elif mode in ['static','reset','fair'] or plan['tie']:parts=[2,7,7]
        else:
            favored=plan['best']^int(mode=='reverse')
            parts=[2,2,2]
            parts[favored+1]=12
    probabilities=[v/16 for v in parts]
    choice=next(j for j in range(3) if coin<sum(parts[:j+1])*2**44) if offer else 0
    first=c['swaps'][i] if train else (choice-1 if choice else k) if offer else last['rank']
    order=[.5,.5] if train else [1-first,first]
    if offer:order=[probabilities[r+1]+probabilities[0]*(r==k) for r in range(2)]
    return dict(version='paired-direction.v1',model=MODEL,index=i,mode=mode,joint=p,preferred=k,first=first,
        candidates=['stop','s0','s1'] if offer else ['stop'],choice=choice,parts=parts,probabilities=probabilities,
        order=c['swaps'][i] if train else None,ordering=order,coin=coin,remaining=16-last['spent'],plan=plan,
        id=series+'-'+str(i),tenantId='paired',at=10000+i*3000,previous=prev,ordered=[old.S[first],old.S[1-first]],
        enable=bool(choice),selected='inspect:'+old.S[first] if choice else 'none',
        budget=dict(actions=1,reads=int(bool(choice)),maxCredits=2.6,modelTokens=0))

def step(m,mode,i,c,a,chosen,hit,extra,last):
    seen=subset(chosen,hit)
    mask=seen if extra is None else seen&subset(a['first'],extra)
    used=seen if mode=='masked' else transpose(mask) if mode=='shuffle' and c['flips'][i] else mask
    if mode in ['static','reset'] or (mode=='frozen' and i>=32):used=None
    updated=posterior(m,used) if used is not None else m
    k=rank(distribution(updated)) if a['plan'] else last['rank']
    if a['plan'] and mode!='shuffle':
        branch=next(x for x in a['plan']['options'][a['choice']]['branches'] if x['chosen']==chosen and x['mask']==mask)
        assert branch['rank']==k
    return dict(mask=mask,used=used,cursor=i+1,rank=k,spent=last['spent']+int(extra is not None),mass=updated)
