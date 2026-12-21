"""Value of a single disclosed label for future allocation under exogenous files.

At boundary i keep the adaptive prefix through i, ignore disclosures after i,
and still update every stream on its free reference history. Incrementally
replace marginal likelihoods by joint ones. The two paths on either side
of a boundary have the same decision and verified result at the boundary.
"""
from score import read,emit,trace,initial,update,cells,quote,check,HI,LO
from results import contrast,compare
from math import fsum
import json

def priority(bids,t,horizon):
    values=[]
    for j,b in enumerate(bids):
        rival=max([0.]+[x['net'] for k,x in enumerate(bids) if k!=j])
        hi=max(0,b['rescued']-rival)
        lo=max(0,b['lost']-rival)
        premium=horizon*b['redirect']*max(0,b['conditional']*hi+(1-b['conditional'])*lo-max(0,b['afterMiss']-rival))
        values.append(b['net']+premium)
    top=max(values)
    if top<=1e-10:return None
    return next((t+j)%len(bids) for j in range(len(bids)) if values[(t+j)%len(bids)]>=top-1e-10)

def grade_path(k,scored,left,right):
    days=trace(k,left)['days']
    n=len(days[0]['state']['evidence'])
    memory=[initial]*n
    order=[]
    direct=[]
    bids=[]
    admissions=[]
    for i,d in enumerate(days):
        a=json.loads(d['admission'])['plan']
        if i>=32:
            order.append([q['first'] for q in a['quotes']])
            direct.append(memory)
            bids.append([quote(w,k) for w,k in zip(memory,order[-1],strict=True)])
            admissions.append(a)
        memory=[update(cells,w,4+2*e['role']+int(e['hit'])) for w,e in zip(memory,d['state']['evidence'],strict=True)]
    def select(t):return priority(bids[t],t,min(4,63-t) if left=='full' else 0)
    choices=[select(t) for t in range(64)]
    assert choices==[r[0] for r in scored[right]['audit']]
    assert order==[r[2] for r in scored[right]['audit']]==[r[2] for r in scored[left]['audit']]
    def payoff(t,j):
        if j is None:return 0.
        return 10.5*scored[left]['audit'][t][1][j]-.4
    # The likelihood ratio joint/reference for each retained fact is
    # conditional on the reference failure and applied exactly once.
    factors=[[1.]*len(cells) for _ in range(n)]
    items=[]
    for t,a in enumerate(admissions):
        for x,y in zip(bids[t],a['quotes'],strict=True):check(y,x)
        j=choices[t]
        assert j==a['selected']
        if j is None:continue
        e=days[t+32]['state']['evidence'][j]
        if e['disclosed'] is None:continue
        assert not e['hit'] and e['role']==order[t][j]
        z=1+e['role']
        ratio=factors[j]
        for h,cell in enumerate(cells):
            ratio[h]*=cell[z if e['disclosed'] else 0]/(cell[z]+cell[0])
        changed=[]
        for u in range(t+1,64):
            w=[p*r for p,r in zip(direct[u][j],ratio,strict=True)]
            norm=fsum(w)
            bids[u][j]=quote([p/norm for p in w],order[u][j])
            new=select(u)
            old=choices[u]
            if new!=old:
                changed.append(dict(index=32+u,without=old,withLabel=new,value=round(payoff(u,new)-payoff(u,old),6)))
                choices[u]=new
        items.append(dict(panel=k,index=32+t,stream=j,rescued=e['disclosed'],changes=changed,
            near=round(fsum(x['value'] for x in changed if x['index']<=36+t),6),
            future=round(fsum(x['value'] for x in changed),6)))
    assert choices==[r[0] for r in scored[left]['audit']]
    check(fsum(x['future'] for x in items),float(scored[left]['logical']-scored[right]['logical']))
    return items

def summarize(items):
    return dict(labels=len(items),anyChange=sum(bool(x['changes']) for x in items),
        wins=sum(x['future']>0 for x in items),losses=sum(x['future']<0 for x in items),
        near=round(fsum(x['near'] for x in items),5),future=round(fsum(x['future'] for x in items),5),
        late=round(fsum(z['value'] for x in items for z in x['changes'] if z['index']>=64),5))

def grade():
    scored=read('scores')
    out=dict(postHoc=True)
    for l,r in [('myopic','marginal'),('full','blind')]:
        items=[x for k,row in enumerate(scored['panels']) for x in grade_path(k,row,l,r)]
        key=l+'-'+r
        groups={k:summarize([x for x in items if x['rescued']==v]) for k,v in [('rescued',True),('unrescued',False)]}
        delta=contrast(scored['pooled'],read('results')['redraw'],l,r)
        check(summarize(items)['late'],float(delta['late']))
        out[key]=dict(total=summarize(items),groups=groups,items=items,
            effect=delta,comparison=compare(scored['panels'],l,r))
        print(key,out[key]['total'],groups)
    return out

if __name__=='__main__':emit('credit',grade())

