"""Independent conditional outcome enumeration. Inputs are frozen numeric observations only."""
from functools import lru_cache
from itertools import product
from math import prod
from fit import learn

model=learn()
G=2**48
C=model['counts']
E=[[n/sum(row) for n in row] for row in C]
P=[sum(row[:2]) for row in E]


def bin_of(value):
    return sum(value>k for k in model['edges'])


def emission(binary):
    return [[sum(r[:2]),sum(r[2:])] for r in E] if binary else E


def posterior(counts,binary):
    table=emission(binary)
    masses=[prod(x**n for x,n in zip(t,counts,strict=True)) for t in table]
    return masses[1]/sum(masses)


def predict(z):
    return P[0]+(P[1]-P[0])*z


def distribution(z,binary):
    lo,hi=emission(binary)
    return [(1-z)*a+z*b for a,b in zip(lo,hi,strict=True)]


def observe(z,x,binary):
    return z*emission(binary)[1][x]/distribution(z,binary)[x]


def select(z):
    return int(predict(z[1])>predict(z[0])+1e-12)


def action_law(j):
    p=((1 if j else 19)*G//20)/G
    return p,1-p


def move(z,j,x,binary):
    y=list(z)
    y[j]=observe(z[j],x,binary)
    return tuple(y)


def value(z,belief,h,binary):
    # Independently track the data-generating posterior z and the actor's
    # smaller information set. Integrate future selected labels, even when
    # a later action would reveal what was missing at purchase.
    probabilities=action_law(select(belief))
    result=[sum(p*predict(q) for p,q in zip(probabilities,z))]
    if h==2:
        result.append(0.)
        for j,p in enumerate(probabilities):
            for x,q in enumerate(distribution(z[j],binary)):
                result[1]+=p*q*value(move(z,j,x,binary),move(belief,j,x,binary),1,binary)[0]
    return result


@lru_cache(4096)
def offer(z,h,binary):
    d=min(h-1,2)
    effects=[[0.]*d for _ in z]
    for target in range(2):
        j=1-target
        if not d:continue
        for x,px in enumerate(distribution(z[0],binary)):
            for y,py in enumerate(distribution(z[1],binary)):
                both=move(move(z,0,x,binary),1,y,binary)
                one=move(z,j,[x,y][j],binary)
                a=value(both,both,d,binary)
                b=value(both,one,d,binary)
                for k in range(d):
                    effects[target][k]+=px*py*action_law(select(z))[j]*(a[k]-b[k])
    return effects

from math import floor
N=64

@lru_cache(None)
def cell(a,b,h):
    """Expected greedy return for an on-grid joint belief."""
    z=(a/N,b/N)
    j=select(z)
    result=0.
    for k,p in enumerate(action_law(j)):
        result+=p*predict(z[k])
        if h>1:
            for x,prob in enumerate(distribution(z[k],False)):
                result+=p*prob*interpolate(move(z,k,x,False),h-1)
    return result

def interpolate(z,h):
    i,j=[min(N-1,floor(N*x)) for x in z]
    u,v=N*z[0]-i,N*z[1]-j
    return sum(cell(i+a,j+b,h)*(u if a else 1-u)*(v if b else 1-v)
               for a,b in product((0,1),repeat=2))

@lru_cache(2048)
def future(z,h):
    if h==1:return [0.,0.]
    costs=[]
    for target in range(2):
        j=1-target
        gain=0.
        for x,px in enumerate(distribution(z[j],False)):
            single=move(z,j,x,False)
            without=interpolate(single,h-1)
            for y,py in enumerate(distribution(z[target],False)):
                gain+=px*py*(interpolate(move(single,target,y,False),h-1)-without)
        costs.append(gain*action_law(select(z))[j])
    return costs
