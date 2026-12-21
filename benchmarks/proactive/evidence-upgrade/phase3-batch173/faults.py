"""Negative tests must fail on a single mutated event, independently of binding.json."""
from copy import deepcopy
from timing_oracle import read,HERE,SOURCE,evaluate,reserve
from itertools import product
from transition_oracle import distribution,UTILITY,fsum
import json,random


def negative():
    pre=read(SOURCE/'traces/0-random.json.gz')['days'][:64]
    n=0
    for mode in ('archive','wait'):
        t=read(HERE/f'native/0-{mode}.json.gz')
        d=t['days'][0]
        a=json.loads(d['admission'])
        r=d['windows'][0]
        for name in ('proposal','prediction','outcome','sample','operation','receipt'):
            bad={'panel':0,'mode':mode,'series':t['series'],'days':[deepcopy(d)]}
            # Keep a complete valid suffix so a length failure cannot pass a test.
            bad['days'].extend(t['days'][1:])
            first=bad['days'][0]
            adm=deepcopy(a)
            window=first['windows'][0]
            saved=window['saved']['records'][0]
            if name=='proposal':
                p=json.loads(adm['proposal'])
                p['alternatives']['reserve']+=1.
                adm['proposal']=json.dumps(p)
            if name=='prediction':adm['laws'][0][0][0]+=.1
            if name=='outcome':saved['verdict']['goalAchieved']=not saved['verdict']['goalAchieved']
            if name=='sample':window['sample']['hit']=not r['sample']['hit']
            if name=='operation':saved['operationId']='unrelated'
            if name=='receipt':
                if mode=='archive':adm['reply']['id']='wrong-day'
                else:adm['reply']={'hit':True}
            first['admission']=json.dumps(adm)
            try:evaluate(0,mode,bad,pre,set())
            except AssertionError:n+=1
            else:raise AssertionError(name)
    assert n==12


def brute():
    rng=random.Random(173)
    for _ in range(8):
        laws=[]
        for j in range(3):
            raw=[rng.randint(0,40) for _ in range(16)]
            laws.append([[x/sum(raw) for x in raw[i:i+4]] for i in range(0,16,4)])
        target,action=reserve(laws)
        for actions in product(range(2),repeat=3):
            immediate=fsum(p*v for t,a in zip(laws,actions) for p,v in zip(map(fsum,t),UTILITY[a]))
            routes=product(*(distribution(t,a,True) for t,a in zip(laws,actions)))
            value=immediate+fsum(p*q*r*(x+y+z+max(b,c,d)) for (p,x,b),(q,y,c),(r,z,d) in routes)
            assert value<=target+1e-9
            if list(actions)==action:assert abs(value-target)<1e-9
    # Last-day payoff for perfect knowledge can choose only the two
    # direct orderings. Each live ordering attains the envelope up to
    # one grid cell from integer sampling. All costs paid once.
    for z in range(4):
        best=max(UTILITY[0][z],UTILITY[1][z])
        for a in (2,3):assert abs(UTILITY[a][z]+.4-best)<1e-12


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    brute()
    negative()
    print('64 opening vectors across 8 synthetic panels, terminal envelope and 12 corruptions verified.')
