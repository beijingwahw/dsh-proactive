"""Enumerate all legal schedules by max convolution of observed-event laws."""
import sys
from pathlib import Path
from itertools import product
from functools import lru_cache
from math import fsum

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch165'))
from value_oracle import (base,check,sha,start,HI,LO,GRID,old,compare_task,native_hash,
    js,UTILITY,plan as history)
from joint_oracle import local

MODES=['window','myopic','first','second','masked','frozen','static','reset','shuffle','never']


def solve(weights,h,available,writing,offset):
    forecasts=[base.forecast(base.cells,w) for w in weights]
    first=[int(q[1]>q[2]+1e-12) for q in forecasts]
    n=len(weights)
    # Derive rewards directly from the dispatch bins. Keep all observable
    # posterior symbols distinct before merging equivalent scalar gains.
    streams=[local(tuple(w),writing) for w in weights] if h==2 else []
    @lru_cache(None)
    def best_gain(actions):
        if not actions:return ((0.,1.),)
        values={}
        for x,p in best_gain(actions[:-1]):
            for y,q in streams[len(actions)-1][actions[-1]][2]:
                z=max(x,y)
                values[z]=values.get(z,0)+p*q
        return tuple(values.items())
    candidates=[]
    for j in [None]+([(k+offset)%n for k in range(n)] if available else []):
        for bits in product((0,1),repeat=n):
            actions=[(b^f)+2*int(i==j) for i,(b,f) in enumerate(zip(reversed(bits),first,strict=True))]
            now=fsum(p*r for q,k in zip(forecasts,actions,strict=True) for p,r in zip(q,UTILITY[k],strict=True))
            future=0.
            if h==2:
                future=fsum(streams[i][k][1] for i,k in enumerate(actions))
                if j is None:future+=fsum(p*g for g,p in best_gain(tuple(actions)))
            candidates.append(dict(actions=actions,selected=j,now=now,next=future,value=now+future))
    best_gain.cache_clear()
    wait=max(x['value'] for x in candidates if x['selected'] is None)
    query=max((x['value'] for x in candidates if x['selected'] is not None),default=None)
    gain=query-wait if available else None
    take=available and gain>1e-10
    k=next(k for k,c in enumerate(candidates) if (c['selected'] is not None)==take and
           c['value']>=(query if take else wait)-1e-10)
    return dict(version='inspection-window.v1',unit='work-credit',price=.4,horizon=h,available=available,
        learnPairs=writing,start=offset,forecasts=forecasts,wait=wait,query=query,advantage=gain,
        candidates=candidates,chosen=k,probabilities=[int(i==k) for i in range(len(candidates))])


def plan(states,mode,i,orders,spent,coin,used):
    prefix=sha([s['direct'] for s in states]) if i else ''
    if i<64:
        p=history(states,'none',i,orders,spent,coin,None)
        return dict(p,version='window-trial.v1',mode=mode,remaining=32-spent,prefix=prefix,window=None,block=None)
    w=[s['allocation'] for s in states]
    allowed=not used and mode!='never' and not (mode=='first' and i%2==1 or mode=='second' and i%2==0)
    h=2 if i%2==0 and mode in ('window','masked','shuffle') else 1
    menu=solve(w,h,allowed,mode!='masked',(i-32)%len(w))
    move=menu['candidates'][menu['chosen']]
    j=move['selected']
    first=[k%2 for k in move['actions']]
    return dict(version='window-trial.v1',index=i,mode=mode,phase='future',model=sha(w),orders=orders,
        coin=coin,remaining=32-spent,prefix=prefix,block=dict(start=i-i%2,expires=i-i%2+2,remaining=int(not used)),
        window=menu,selected=j,quotes=[base.quote(x,f) for x,f in zip(w,first,strict=True)],
        ordering=[[1-f,f] for f in first],readProbabilities=[int(k==j) for k in [None,*range(len(w))]])


def learn(states,mode,i,samples):
    if i<48:return base.advance(states,'myopic',i,samples)
    if i>=64 and mode in ('static','frozen'):return states
    if i>=64 and mode=='masked':samples=[dict(s,disclosed=None) for s in samples]
    post=base.advance(states,'shuffle' if mode=='shuffle' and i>=64 else 'myopic',i,samples)
    if i==63 and mode in ('static','reset') or i>=64 and mode=='reset':post=start(len(states))
    return [dict(s,allocation=p['allocation']) for s,p in zip(states,post,strict=True)]
