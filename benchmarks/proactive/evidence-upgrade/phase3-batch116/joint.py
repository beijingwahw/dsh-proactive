"""Independent evidence integral and Bellman recursion.
Count observations as (wins0, misses0, wins1, misses1, shared-outcome).
The final code is -1 for impossible common, 0/1 for a shared label and
2 for no shared observation. Only one simultaneous pair is possible.
"""
from functools import lru_cache
from math import comb
from fractions import Fraction

GRID=2**48
CUTS=[(GRID*19//20)/GRID,(GRID//20)/GRID]
START=(0,0,0,0,2)


def add(state,i,y):
    v=list(state)
    v[2*i+1-y]+=1
    return tuple(v)


def both(s,x,y):
    assert s[4]==2
    return (*add(add(s,0,x),1,y)[:4],x if x==y else -1)


def normalizer(w,l):
    return (w+l+1)*comb(w+l,w)


def evidence(s,independent):
    # Marginal likelihoods via beta integrals of the entire sequence.
    a,b,c,d,t=s
    u=normalizer(a,b)*normalizer(c,d)
    v=normalizer(a+c-(t==1),b+d-(t==0)) if t>=0 else None
    return (1,u) if independent or v is None else (u+v,u*v)


@lru_cache(150000)
def table(s,independent=False):
    a,b,c,d,t=s
    base,den=evidence(s,independent)
    p=0 if independent or t<0 else den//normalizer(a+c-(t==1),b+d-(t==0))/base
    out=[]
    for x,y in ((0,0),(0,1),(1,0),(1,1)):
        # Integrate another pair of goals, whether or not either is bought.
        u=normalizer(a+x,b+1-x)*normalizer(c+y,d+1-y)
        if x==y and t>=0 and not independent:
            v=normalizer(a+c+x-(t==1),b+d+1-x-(t==0))
            out.append((u+v)*den/(base*u*v))
        else:
            out.append(den/(base*u))
    marg=[]
    for j in range(2):
        num,div=evidence(add(s,j,1),independent)
        marg.append(num*den/(div*base))
    return p,tuple(out),tuple(marg)


def weights(j):
    return CUTS[j],1-CUTS[j]


def best(s):
    a,b,c,d,_=s
    return int((a+1)*(c+d+2)<(c+1)*(a+b+2))


@lru_cache(250000)
def value(s,h,independent=False,spent=False):
    # Count expected goals and read probability separately, retaining
    # exact grid weights. Maximize expected benefit less read charges.
    if not h:
        return (0.,0.,0.)
    law=weights(best(s))
    _,cells,m=table(s,independent)
    base=wait=spend=0.
    for j in (0,1):
        for y in (0,1):
            w=law[j]*(m[j] if y else 1-m[j])
            no,goals,read,*_=value(add(s,j,y),h-1,independent,spent)
            base+=w*(y+no)
            wait+=w*(y+goals)
            spend+=w*read
    if spent:
        return base,base,0.
    sums=[base,0.,0.]
    now=[sum(w*x for w,x in zip(law,m)),0.,0.]
    for idx,w in enumerate(cells):
        x,y=divmod(idx,2)
        for t in (0,1):
            prefer=t if (x,y)[t] else 1-t
            for j,p in enumerate(weights(prefer)):
                hit=(x,y)[j]
                post=add(s,j,hit) if t==j else both(s,x,y)
                tail=value(post,h-1,independent,True)[0]
                sums[t+1]+=p*w*(hit+tail)
                now[t+1]+=p*w*hit
    option=10.5*(wait-base)-.4*spend
    raw=[0.]+[10.5*(v-base)-.4 for v in sums[1:]]
    k=2 if raw[2]>raw[1]+1e-12 else 1
    chosen=k if raw[k]>option+1e-12 else 0
    return base,sums[k] if chosen else wait,1. if chosen else spend,chosen,option,spend,raw,now,sums


def history(seq):
    state=START
    for x in seq:
        j,y=divmod('abcd'.index(x),2)
        state=add(state,j,y)
    return state
