"""Independent one-day decision evaluator. Use the joint dispatch utilities;
derive every settled bound from all states matching the actual disclosure."""
from pathlib import Path
from itertools import product
from math import fsum
import sys,json,inventory
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch165'))
from value_oracle import (base,check,sha,start,HI,LO,GRID,collection,shuffle,old,compare_task,native_hash,js,
    values,UTILITY,branches,replace,review,learn,plan as archived)
import value_receipt
ONLINE=['duration','renew','limited','free','force']
MODES=ONLINE+['none','greedy','lookahead','myopic','frozen','static','reset','shuffle']
LIMIT=113


def select(v):
    return next(i for i,x in enumerate(v) if max(v)-x<=1e-10)


def observation(z,d,first,paid):
    probe=z[first] if paid else None
    chosen=first^int(d>=(LO if probe is False else HI))
    return chosen,z[chosen],probe


def contrast(f,j,first,chosen,baseline):
    obs=f['chosen'],f['hit'],f['inspected']
    return min(105*(obs[1]-observation(z,f['draw'],first,j==baseline)[1])
               for z in product([False,True],repeat=2) if observation(z,f['draw'],first,j==chosen)==obs)


class Renewal:
    def __init__(self,mode,decision,states,scope,streams):
        self.mode=mode
        self.first=decision['first']
        self.b=decision['choice']
        self.scope=scope
        self.streams=streams
        self.floor=self.used=0
        self.open=[]
        self.day=64
        self.w=tuple(tuple(s['allocation']) for s in states)
        assert self.b==select(self.bids(self.w))
        self.answers=[]

    def bids(self,w):
        payoff=[values(base.forecast(base.cells,row)) for row in w]
        return [u[2+f]-u[f] for u,f in zip(payoff,self.first,strict=True)]

    def choose(self,bids,floor):
        return select(bids) if self.mode=='free' or floor>=-8 else self.b

    def continuation(self,q,choice):
        if self.day==95:return 0.
        w=replace(self.w,q,False)
        factor=(HI-LO)/GRID
        ref=1+self.first[self.b]
        other=1+self.first[choice]
        def terms():
            for a,m in zip(base.cells,w[self.b],strict=True):
                for b,n in zip(base.cells,w[choice],strict=True):
                    risk=(a[ref]+a[0])*factor*(1-factor*b[other])
                    remain=(1-risk)*(1-(1-risk)**(95-self.day))/risk
                    yield remain*(b[other]-a[ref])*factor*10.5*m*n
        return fsum(terms())

    def offer(self):
        bids=self.bids(self.w)
        stop=self.choose(bids,self.floor)
        choices=[]
        if self.mode in ['duration','renew','force'] and self.used<2 and self.floor>=-109:
            for q in self.open:
                j=q['stream']
                z=1+q['role']
                p=fsum(w*row[z]/(row[0]+row[z]) for w,row in zip(self.w[j],base.cells,strict=True))
                def branch(hit):
                    alt=self.bids(replace(self.w,q,hit))
                    after=self.floor-4+105*int(not hit)
                    winner=self.choose(alt,after)
                    future=self.continuation(q,winner) if (self.mode=='duration' and not hit and self.floor<-8 and winner!=self.b) else 0.
                    return dict(floor=after,choice=winner,future=future,increment=alt[winner]-alt[stop]+future)
                yes,no=branch(True),branch(False)
                gain=fsum([yes['increment']*p,no['increment']*(1-p),-.4])
                choices.append(dict(question=q,p=p,fail=no,gain=gain,**{'pass':yes}))
        pick=select([x['gain'] for x in choices]) if choices else -1
        if pick>=0 and self.mode!='force' and choices[pick]['gain']<=1e-10:pick=-1
        return dict(version='inspection-renewal.v1',mode=self.mode,index=self.day,start=self.floor,
            limit=None if self.mode=='free' else LIMIT,used=self.used,remaining=2-self.used,posterior=sha(list(map(list,self.w))),
            baseline=self.b,first=self.first,bids=bids,stop=stop,choices=choices,
            next=choices[pick]['question'] if pick>=0 else None,
            probabilities=[int(i==pick) for i in range(-1,len(choices))])

    def accept(self,q,answer):
        assert q in self.open and answer['operation']==q['operation'] and answer['revision']==q['revision']
        assert type(answer['qualifies']) is bool and self.used<2 and q['index']<self.day
        self.open.remove(q)
        self.used+=1
        self.floor-=4
        assert self.floor>=-LIMIT
        self.floor+=105*int(not answer['qualifies'])
        self.w=replace(self.w,q,answer['qualifies'])
        self.answers.append(answer)

    def plan(self,orders,spent,coin):
        bids=self.bids(self.w)
        selected=self.choose(bids,self.floor)
        proposed=select(bids)
        model=sha(list(map(list,self.w)))
        authorization=dict(baseline=self.b,proposed=proposed,start=self.floor,reserve=105*int(proposed!=self.b),
            allowed=selected==proposed,used=self.used,expires=self.day+1,posterior=model)
        decision=dict(first=self.first,choice=selected,coin=coin,probabilities=[int(i==selected) for i in range(len(bids))])
        quotes=[base.quote(w,f) for w,f in zip(self.w,self.first,strict=True)]
        return dict(version='daily-trial.v1',index=self.day,mode=self.mode,orders=orders,coin=coin,phase='future',
            remaining=50-spent,quotes=quotes,model=model,design=None,collection=None,alternatives=list(range(len(bids))),
            decision=decision,selected=selected,authorization=authorization,ordering=[[1-f,f] for f in self.first],
            readProbabilities=[0,*decision['probabilities']])

    def settle(self,states,samples,selected,facts):
        # Use actual revealed bits only. Future outcomes and uninspected labels are excluded.
        increments=[contrast(f,j,self.first[j],selected,self.b) for j,f in enumerate(facts)]
        delta=sum(increments)
        f=facts[self.b]
        if increments[self.b]<0:
            assert f['inspected'] is None and not f['hit'] and selected!=self.b
            rev=sha(['renewal-revision.v1',self.scope,self.streams[self.b],self.day,1-f['chosen']])
            self.open.append(dict(revision=rev,operation=inventory.operation(self.scope,rev),index=self.day,
                                  stream=self.b,role=f['chosen'],hit=False))
        self.floor+=delta
        assert self.mode=='free' or self.floor>=-LIMIT
        interim=[dict(s,allocation=list(w)) for s,w in zip(states,self.w,strict=True)]
        new=base.advance(interim,'myopic',self.day,samples)
        self.w=tuple(tuple(s['allocation']) for s in new)
        self.day+=1
        return [dict(s,allocation=list(w)) for s,w in zip(states,self.w,strict=True)],dict(
            floor=self.floor,delta=delta,unresolved=[x['operation'] for x in self.open])


def plan(states,mode,i,orders,spent,coin,decision,daily):
    if daily:return daily.plan(orders,spent,coin)
    p=archived(states,mode,i,orders,spent,coin,decision)
    return dict(p,authorization=None)


def update(states,mode,i,samples,p,history,facts,protocol,streams,daily):
    if daily:return daily.settle(states,samples,p['selected'],facts)
    return learn(states,mode,i,samples,p,history,facts,protocol,streams),None
