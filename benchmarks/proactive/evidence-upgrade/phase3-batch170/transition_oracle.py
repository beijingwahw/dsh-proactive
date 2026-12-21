"""Independent value oracle. Enumerate dispatch bins and visible events.
Propagate conditional probabilities, convolving the possible largest gains."""
import sys
from math import fsum
from functools import lru_cache
from corpus import HERE,PREV,MODES,fit
sys.path.insert(0,str(PREV))
import window_oracle as old
from window_oracle import base,check,sha,HI,LO,GRID,UTILITY
from joint_oracle import outcomes

PRIOR=fit()
ROWS=PRIOR['cells']
FIXED=[[q]*4 for q in ROWS]
BOTH=FIXED+PRIOR['chains']


def kernels(mode):return FIXED if mode=='iid' else BOTH
def initial(mode):
    n=len(kernels(mode))
    return [[x/n for x in ROWS[j%len(ROWS)]] for j in range(n)]


def update(mode,mass,s):
    compatible=[z for z in range(4) if base.bit(z,s['role'])==s['hit'] and
                (s['disclosed'] is None or base.bit(z,1-s['role'])==s['disclosed'])]
    # JS addition order for the state commitment, fsum for decision values.
    denom=0.
    out=[]
    for m,t in zip(mass,kernels(mode),strict=True):
        for z in compatible:denom+=m[z]
        row=[]
        for k in range(4):
            a=0.
            for z in compatible:a+=m[z]*t[z][k]
            row.append(a)
        out.append(row)
    assert abs(fsum(map(fsum,out))-denom)<1e-10
    return [[x/denom for x in row] for row in out]


def table(mode,mass):
    pairs=list(zip(mass,kernels(mode),strict=True))
    return [[fsum(p[i]*t[i][j] for p,t in pairs) for j in range(4)] for i in range(4)]


def distribution(matrix,action,paired):
    groups={}
    for z,row in enumerate(matrix):
        for p,r,seen,blind in outcomes(action,z):
            event=seen if paired else blind
            group=groups.setdefault(event,[0.]*4)
            for y,prob in enumerate(row):group[y]+=p*prob
    law=[]
    for v in groups.values():
        p=fsum(v)
        if not p:continue
        means=[fsum(x*r for x,r in zip(v,rewards,strict=True))/p for rewards in UTILITY]
        direct=max(means[:2])
        law.append((p,direct,max(means)-direct))
    assert abs(fsum(p for p,_,_ in law)-1)<1e-10
    return law


def solve(tables,h,available,paired,start):
    forecasts=[[fsum(r) for r in m] for m in tables]
    n=len(tables)
    first=[int(q[1]>q[2]+1e-12) for q in forecasts]
    moves=[(None,first)]
    if available:
        for k in range(n):
            j=(start+k)%n
            for a in [first[j]+2,3-first[j]]:
                moves.append((j,first[:j]+[a]+first[j+1:]))
    @lru_cache(None)
    def branches(j,a):return distribution(tables[j],a,paired)
    choices=[]
    for paid,actions in moves:
        now=fsum(p*r for q,a in zip(forecasts,actions,strict=True) for p,r in zip(q,UTILITY[a],strict=True))
        later=0.
        if h==2:
            best={0.:1.}
            for j,a in enumerate(actions):
                outcomes=branches(j,a)
                later+=fsum(p*d for p,d,_ in outcomes)
                if paid is None:
                    combined={}
                    for p,d,g in outcomes:
                        for x,y in best.items():
                            key=max(x,g)
                            combined[key]=combined.get(key,0.)+p*y
                    best=combined
            later+=fsum(x*y for x,y in best.items())
        choices.append(dict(actions=actions,selected=paid,now=now,next=later,value=now+later))
    branches.cache_clear()
    def best_index(field):
        v=max(x[field] for x in choices)
        return next(i for i,x in enumerate(choices) if x[field]>=v-1e-10)
    g=best_index('now')
    opt=best_index('value')
    chosen=opt if choices[opt]['value']-choices[g]['value']>1e-10 else g
    return dict(version='transition-plan.v1',price=.4,horizon=h,available=available,paired=paired,start=start,
        forecasts=forecasts,tables=tables,candidates=choices,greedy=g,chosen=chosen,
        probabilities=[int(j==chosen) for j in range(len(choices))])


class Reference:
    def __init__(self,n,mode):
        self.mode=mode
        self.prefix=old.start(n)
        self.memory=[initial(mode)]*n
        self.signature=None
        self.direct=''

    def plan(self,i,orders,spent,coin,used):
        mode=self.mode
        if i<64:
            p=old.plan(self.prefix,mode,i,orders,spent,coin,used)
            return dict(p,version='transition-trial.v1')
        n=len(self.memory)
        h=2 if i%2==0 and mode in ('temporal','iid','masked','shuffle') else 1
        w=solve([table(mode,m) for m in self.memory],h,not used and mode!='never',mode!='masked',(i-32)%n)
        move=w['candidates'][w['chosen']]
        selected=move['selected']
        quotes=[dict(first=a%2,joint=q) for a,q in zip(move['actions'],w['forecasts'],strict=True)]
        return dict(version='transition-trial.v1',mode=mode,remaining=32-spent,prefix=self.direct,index=i,phase='future',
            orders=orders,coin=coin,model=self.signature,block=dict(start=i-i%2,expires=i-i%2+2,remaining=int(not used)),
            window=w,selected=selected,quotes=quotes,ordering=[[1-q['first'],q['first']] for q in quotes],
            readProbabilities=[int(j==selected) for j in [None,*range(n)]])

    def learn(self,i,samples):
        mode=self.mode
        if i<64:
            self.prefix=old.learn(self.prefix,'window',i,samples)
            self.direct=sha([s['direct'] for s in self.prefix])
        if i<64 or mode not in ('static','frozen'):
            def observation(j):
                s=samples[j-1 if mode=='shuffle' and i>=64 else j]
                return dict(s,disclosed=None) if mode=='masked' and i>=64 else s
            self.memory=[update(mode,w,observation(j)) for j,w in enumerate(self.memory)]
            if mode=='static' and i==63 or mode=='reset' and i>=63:
                self.memory=[initial(mode)]*len(self.memory)
            self.signature=sha(self.memory)
