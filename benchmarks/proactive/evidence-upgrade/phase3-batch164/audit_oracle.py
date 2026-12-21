"""Independent backwards induction in units of tenths of a credit / grid.
No observed labels enter a policy before the corresponding receipt."""
from pathlib import Path
from functools import lru_cache
import sys,json,math,hashlib
import inventory
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch163'))
from menu_oracle import base,check,sha,start,HI,LO,GRID,plan as collection,shuffle
from grade import old,compare_task,native_hash,js
MODES=['adaptive','one','complete','none','first','second','myopic','static','reset','shuffle']

@lru_cache(None)
def terminal(lo,hi):
    if hi<=0:return 0,0
    if lo>=0:return 0,GRID
    # Find the first cell for which the cost in the negative state exceeds
    # that in the positive state. Check both adjacent cells.
    a,b=0,GRID
    while a+1<b:
        m=(a+b)//2
        if -lo*m>=hi*(GRID-m):b=m
        else:a=m
    return min((105*max(-lo*k,hi*(GRID-k)),k) for k in (a,b))


@lru_cache(None)
def solve(lo,hi,depth):
    stop,k=terminal(lo,hi)
    if depth==0 or lo==hi:return stop,None
    query=4*GRID+max(solve(lo,hi-1,depth-1)[0],solve(lo+1,hi,depth-1)[0])
    return min(query,stop),query


def status(questions,method,answers):
    lo=hi=0
    unresolved=[]
    for q in questions:
        sign=q['sign']
        if q['operation'] in answers:
            amount=sign*answers[q['operation']]
            lo+=amount
            hi+=amount
        else:
            unresolved.append(q)
            lo+=min(sign,0)
            hi+=max(sign,0)
    rank=lambda x:(-(x['probability'] if (lo+hi>=0)==(x['sign']==1) else 1000000-x['probability']),
                    x['index'],x['stream'])
    left=16-len(answers)
    stop,k=terminal(lo,hi)
    _,cost=solve(lo,hi,min(left,1) if method=='one' else left)
    more=cost is not None and cost<stop
    ask=left and unresolved and (method=='complete' or method in ('one','adaptive') and more)
    cells={'first':0,'second':GRID}.get(method,k)
    return dict(lower=lo,upper=hi,left=left,used=len(answers),next=min(unresolved,key=rank) if ask else None,
        plan=dict(stop=dict(loss=stop/(10*GRID),cells=k),read=None if cost is None else cost/(10*GRID),query=more),cells=cells)


def review(mode,items,coin,lookup):
    method={'static':'first','reset':'first','myopic':'second','shuffle':'second'}.get(mode,mode)
    spec=dict(method=method,budget=16,items=items)
    history={}
    steps=[]
    while True:
        s=status(items,method,history)
        q=s['next']
        if q is None:break
        answer=dict(operation=q['operation'],revision=q['revision'],qualifies=lookup(q))
        history[q['operation']]=answer['qualifies']
        steps.append(dict(before=s,answer=answer))
    p=s['cells']/GRID
    return spec,dict(steps=steps,stop=s,decision=dict(choice=int(coin<s['cells']),probabilities=[1-p,p],coin=coin))


def transition(states,history,mode,proof):
    if mode in ('static','reset'):m=start(len(states))
    elif mode=='shuffle':m=shuffle(history['base'],history['events'])
    else:m=states
    return [dict(s,allocation=v['allocation']) for s,v in zip(states,m,strict=True)]


def plan(states,mode,i,orders,spent,coin,decision):
    n=len(states)
    reference=[s['direct'] for s in states]
    paired=[s['allocation'] for s in states]
    ordersProb=probs=alts=design=coll=None
    if i<48:
        c=collection(states,'paired',i,orders,spent,coin)
        selected,phase,quotes,coll,design,ordersProb,probs,model=[c[k] for k in
            ['selected','phase','quotes','collection','design','ordering','readProbabilities','model']]
    else:
        phase='review' if i<64 else 'future'
        orderLaw=paired if i>=64 and mode in ('static','reset','myopic') else reference
        first=[int(q[1]>q[2]+1e-12) for w in orderLaw for q in [base.forecast(base.cells,w)]]
        quotes=[base.quote(w,f) for w,f in zip(paired,first,strict=True)]
        rotation=(i-48)%n
        net=[x['net'] for x in quotes]
        best=next(k for j in range(n) for k in [(j+rotation)%n] if max(net)-net[k]<=1e-10)
        alts=[rotation,best]
        selected=None if i<64 else alts[decision['choice']]
        model=sha([reference,paired])
        ordersProb=[[1-f,f] for f in first]
        probs=[int(j==selected) for j in [None,*range(n)]]
    return dict(version='transfer-trial.v1',index=i,mode=mode,orders=orders,coin=coin,phase=phase,remaining=64-spent,
        quotes=quotes,model=model,design=design,collection=coll,alternatives=alts,decision=decision,selected=selected,
        ordering=ordersProb,readProbabilities=probs)


def learn(states,mode,i,samples,p,history,facts,protocol,streams):
    if i==32:history['base']=states
    if 32<=i<48:history.setdefault('events',[]).append(samples)
    if 48<=i<64 and p['alternatives'][0]!=p['alternatives'][1]:
        for sign,j in zip([-1,1],p['alternatives'],strict=True):
            f=facts[j]
            if not LO<=f['draw']<HI or f['hit']:continue
            q=p['quotes'][j]
            rev=sha(['audit-revision.v1',protocol,streams[j],i,1-q['first']])
            op=inventory.operation(protocol,rev)
            history['items'].append(dict(revision=rev,operation=op,index=i,stream=j,sign=sign,
                probability=math.floor(1000000*q['conditional']+.5)))
    if i<48:return base.advance(states,'myopic',i,samples)
    if i>=64 and mode=='myopic':
        new=base.advance(states,'myopic',i,samples)
        return [dict(v,direct=x['direct']) for x,v in zip(states,new,strict=True)]
    return states
