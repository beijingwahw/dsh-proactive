"""Independent evaluator for the paired file filter. Explicit Markov matrices
and marginalisation, including every hidden branch on a paid observation."""
import json,sys,importlib.util
from math import fsum,isfinite
from pathlib import Path
from fit import HERE,fit

ROOT=HERE.parents[3]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    obj=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj
archive=module('drift_data',HERE/'data.py')
sys.path.insert(0,str(HERE.parent/'phase3-batch126'))
old=module('file_oracle',HERE.parent/'phase3-batch126'/'verify.py')
H=old.H
def read(name):
    return json.loads((HERE/(name+'.json')).read_bytes())
prior=read('prior')
states=[(h,x) for h in prior['hazards'] for x in range(5)]
levels=prior['levels']
matrix=[[h/5+(1-h)*(i==j) if h==k else 0. for k,j in states] for h,i in states]
sparse=[[(j,p) for j,p in enumerate(row) if p] for row in matrix]

def check(x,y):
    if type(y)==float:
        assert type(x) in (int,float) and isfinite(x) and abs(x-y)<1e-9,(x,y)
    elif type(y)==dict:
        assert type(x)==dict and x.keys()==y.keys()
        for k,v in y.items():
            try:check(x[k],v)
            except AssertionError as error:raise AssertionError((k,*error.args)) from None
    elif type(y)==list:
        assert type(x)==list and len(x)==len(y)
        for a,b in zip(x,y,strict=True):check(a,b)
    else:assert type(x)==type(y) and x==y,(x,y)

def load():
    if not __debug__:raise RuntimeError('enable assertions')
    freeze=(HERE/'freeze.json').read_bytes()
    assert old.sha(freeze)=='a770c361a30896ba2ebf5f077077062f4fca7e02612d5342a2d81ffcc8c0bb72'
    for k,h in json.loads(freeze).items():
        raw=(ROOT/k).read_bytes()
        assert h in (old.sha(raw),old.sha(raw.replace(b'\r\n',b'\n'))),k
    cfg=archive.spec()
    used=set()
    for n in range(125,147):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():
            used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    assert len({s['repo'].lower() for s in cfg['sources']}-used)==10
    assert prior==fit()
    data=archive.materialize()
    raw=(HERE/'inputs.json').read_bytes()
    assert data==json.loads(raw)
    assert len(data['cases'])==len(data['eligible'])*4
    return data,cfg,old.sha(raw)

def initialize(mode):
    return [[p/5 for p in ([1.,0.,0.,0.] if mode=='stationary' else prior['prior']) for _ in levels] for _ in range(2)]

def move(w):
    v=[0.]*20
    for i,a in enumerate(w):
        for j,p in sparse[i]:v[j]+=a*p
    return v

def mean(w):
    return fsum(p*levels[i] for p,(_,i) in zip(w,states))

# Backwards expectation for each possible present hidden state.
future=[0.]*20
for _ in range(4):
    future=[fsum(p*(levels[states[j][1]]+future[j]) for j,p in links) for links in sparse]

def block(w):
    return fsum(a*b for a,b in zip(future,w))

def symbol(v,binary):
    assert type(v)==int and v>=0
    if binary:return int(v>1000)
    return 0 if v<=800 else 1 if v<=1000 else 2 if v<=1250 else 3

def observe(w,y,binary):
    def likelihood(i):
        row=prior['emissions'][i]
        if binary:return fsum(row[2*y:2*y+2])
        return row[y]
    raw=[a*likelihood(i) for a,(_,i) in zip(w,states)]
    z=fsum(raw)
    return z,[a/z for a in raw]

def choose(p):
    return int(p[1]>p[0]+1e-12)

def expected(p,k):
    return H*p[k]+(1-H)*p[1-k]

def offer(mass,mode,other,remaining,flip):
    binary=mode=='binary'
    scores=list(map(block,mass))
    rank=choose(scores)
    stop=expected(scores,rank)
    branches=[]
    for y in range(2 if binary else 4):
        prob,posterior=observe(mass[other],y,binary)
        q=scores[:]
        q[other]=block(posterior)
        k=choose(q)
        branches.append(dict(symbol=y,prob=prob,scores=q,rank=k,hits=expected(q,k)))
    check(fsum(b['prob'] for b in branches),1.)
    check(fsum(b['prob']*b['scores'][other] for b in branches),scores[other])
    hits=fsum(b['prob']*b['hits'] for b in branches)
    net=10.5*(hits-stop)-.4
    read=mode=='fixed' or (mode not in {'free','static','reset','frozen'} and net>1e-10)
    return dict(horizon=4,remaining=remaining,price=.4,unit='work-credit',other=other^flip,
        scores=scores,rank=rank,stop=stop,branches=branches,hits=hits,net=net,read=read,
        candidates=['stop','observe'],probabilities={'stop':int(not read),'observe':int(read)})

def admission(i,mode,mass,rank,series,spent):
    a,b=map(mean,mass)
    return dict(version='paired-drift.v1',corpus=prior['corpus'],mode=mode,index=i,rank=rank,
        draw=rank if i<32 else None,probabilities=[.5,.5] if i<32 else [1-rank,rank],
        joint=[(1-a)*(1-b),(1-a)*b,a*(1-b),a*b],expected=expected([a,b],rank),
        remaining=16-spent,tenantId='paired',id=series+'-'+str(i),at=10000+3000*i,
        enable=False,selected='none',ordered=[old.S[rank],old.S[1-rank]],
        budget=dict(actions=1,modelTokens=0,maxCredits=2.2))
