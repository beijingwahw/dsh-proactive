"""Finite two-date intervention under exogenous file truth and fixed dispatch.
The oracle conditions on literal observed facts and refilters the full belief."""
from math import fsum
from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch170'))
from transition_oracle import PRIOR,check,sha,old,HI,LO,GRID,solve,table,initial,update
MODES=['adaptive','random','paired','direct','frozen','reset','static','shuffle','never']
PRIMARY=MODES[:4]


def outcome(z,a,u):
    x,y=bool(z&2),bool(z&1)
    f=a%2
    seen=(x,y)[f] if a>=2 else None
    chosen=f^int(u>=(LO if seen is False else HI))
    ref=f^int(u>=HI)
    hit=(x,y)[chosen]
    return (dict(chosen=chosen,draw=u,inspected=seen,hit=hit),
            dict(role=ref,hit=(x,y)[ref],disclosed=(x,y)[1-ref] if a>=2 and chosen!=f else None),
            105*int(hit)-22-4*int(a>=2))


def matches(z,a,f):
    fact=outcome(z,a,f['draw'])[0]
    return all(f[k]==v for k,v in fact.items())


def interval(first,nextplan,nextfacts,truth=None):
    menu,facts,models=first
    ass=menu['assignment']
    streams=[]
    for j,m in enumerate(models):
        actual=ass['actions'][j]
        later=nextplan['window']['assignment']['actions'][j]
        f,g=facts[j],nextfacts[j]
        today=[z for z in range(4) if matches(z,actual,f)]
        tomorrow=[y for y in range(4) if matches(y,later,g)]
        assert today and tomorrow
        if truth is not None:
            assert truth[0][j] in today and truth[1][j] in tomorrow
            today,tomorrow=[truth[0][j]],[truth[1][j]]
        values=[]
        for z in today:
            arms=[]
            for k in ('direct','paired'):
                w=menu[k]
                act=w['candidates'][w['chosen']]['actions'][j]
                _,obs,now=outcome(z,act,f['draw'])
                # Refitting the hypothetical history is only for counterfactual
                # evaluation. The native trajectory is scored from its receipts.
                after=update('temporal',m,obs)
                q=list(map(fsum,zip(*after)))
                action=int(q[1]>q[2]+1e-12)
                if act==actual:assert action==later
                arms.append((now,action))
            for y in tomorrow:
                rewards=[(v,outcome(y,a,g['draw'])[2]) for v,a in arms]
                a,b=[p-d for d,p in zip(*rewards)]
                values.append(dict(now=a,later=b,total=a+b))
        def extrema(key):
            vals=[v[key] for v in values]
            return dict(lower=min(vals),upper=max(vals))
        streams.append(dict(worlds=len(values),**{k:extrema(k) for k in ('now','later','total')}))
    return dict(unit='tenths',streams=streams,**{k:{s:sum(r[k][s] for r in streams) for s in ('lower','upper')}
            for k in ('now','later','total')})


class Reference:
    def __init__(self,n,mode):
        self.mode=mode
        self.prefix=old.start(n)
        self.mem=[initial('temporal')]*n
        self.other=self.mem
        self.direct=''
        self.signature=None
        self.bounds=dict(lower=0,upper=0)
        self.evidence=None
        self.start=None
        self.actual=None

    def plan(self,i,orders,spent,coin,used):
        common=dict(version='inspection-excursion.v1',mode=self.mode,remaining=32-spent,prefix=self.direct,
                    interval=dict(self.bounds))
        if i<64:return dict(old.plan(self.prefix,self.mode,i,orders,spent,coin,used),**common)
        opening=i%2==0
        allowed=opening and self.mode!='never'
        n=len(self.mem)
        def propose(m):return solve([table('temporal',x) for x in m],1,allowed,False,(i-32)%n)
        paired=propose(self.mem)
        direct=propose(self.other) if opening else paired
        w=1
        if opening:
            if self.mode=='adaptive':
                w=.75 if self.bounds['lower']>0 else .25 if self.bounds['upper']<0 else .5
            if self.mode=='random':w=.5
            if self.mode=='direct':w=0
        moves=[x['candidates'][x['chosen']] for x in (direct,paired)]
        distinct=moves[0]['actions']!=moves[1]['actions']
        arm=int(coin<w*GRID)
        actions=moves[arm]['actions']
        probs=[1-w,w] if distinct else [1]
        ass=dict(coin=coin,distinct=distinct,assigned=arm,probability=w,
            choices=[x['actions'] for x in moves[:len(probs)]],probabilities=probs,
            chosen=arm if distinct else 0,actions=actions)
        reads=[0]*(n+1)
        for x,v in zip(moves,[1-w,w]):
            idx=x['selected']
            reads[0 if idx is None else 1+idx]+=v
        ass['readProbabilities']=reads
        quotes=[dict(first=a%2,joint=q) for a,q in zip(actions,(direct,paired)[arm]['forecasts'],strict=True)]
        return dict(**common,index=i,phase='future',orders=orders,coin=coin,model=self.signature,
            block=dict(start=i-i%2,expires=i-i%2+2,remaining=int(allowed)),
            window=dict(direct=direct,paired=paired,assignment=ass),selected=moves[arm]['selected'],
            quotes=quotes,ordering=[[1-q['first'],q['first']] for q in quotes],readProbabilities=reads)

    def learn(self,i,samples,plan,facts,truth=None):
        mode=self.mode
        self.evidence=self.actual=None
        if i<64:
            self.prefix=old.learn(self.prefix,'window',i,samples)
            self.direct=sha([s['direct'] for s in self.prefix])
        elif mode in PRIMARY:
            if i%2==0:
                self.start=(plan['window'],facts,self.mem)
                self.truth=truth
            else:
                self.evidence=interval(self.start,plan,facts)
                if truth is not None:
                    self.actual=interval(self.start,plan,facts,[self.truth,truth])
                    for k in ('now','later','total'):
                        assert self.evidence[k]['lower']<=self.actual[k]['lower']<=self.evidence[k]['upper']
                for s in self.bounds:self.bounds[s]+=self.evidence['total'][s]
                self.start=None
        if i<64 or mode not in ('static','frozen'):
            obs=samples[-1:]+samples[:-1] if i>=64 and mode=='shuffle' else samples
            def step(m,blind):
                return [update('temporal',v,dict(s,disclosed=None) if blind else s)
                        for v,s in zip(m,obs,strict=True)]
            self.mem=step(self.mem,False)
            self.other=step(self.other,i>=64)
            if mode=='static' and i==63 or mode=='reset' and i>=63:
                self.other=self.mem=[initial('temporal')]*len(samples)
            self.signature=sha([list(x) for x in zip(self.other,self.mem,strict=True)])
