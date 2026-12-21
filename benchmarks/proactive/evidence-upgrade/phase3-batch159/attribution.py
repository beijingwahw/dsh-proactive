"""Exploratory controls for recency and collection dependence. No estimation
of causal deployment effects. Evaluate only on the fixed common history."""
from grade import read,emit,base,HI,LO
from math import fsum

def price(q):
    return 10.5*(HI-LO)/2**48*q-.4

def replay():
    logs=read('logs')
    warm=read('warmup')
    panels=read('inputs')['cases']
    n=len(panels)//4
    controls={k:[] for k in ('limit','first1','first2','first3','first4','first8','first16','sameCount','sameEnd','all')}
    deletions=[]
    groups=[]
    for j,days in enumerate(warm):
        streams=panels[j::4]
        history=[[] for _ in streams]
        extras=[]
        for i,day in enumerate(days):
            for k,f in enumerate(day['facts']):
                first=day['plan']['reference'][k]['first']
                role=first^int(f['draw']>=HI)
                y=f['hit'] if f['chosen']==role else f['inspected']
                code=4+role*2+int(y)
                if f['inspected'] is not None and f['chosen']!=first:
                    z=(2-first)*int(f['inspected'])+(1+first)*int(f['hit'])
                    assert base.bit(z,role)==y
                    extras.append((k,i,code,z))
                    code=z
                history[k].append(code)
        entries=logs[j*48:(j+1)*48]
        def run(erase):
            weights=[]
            for k,h in enumerate(history):
                w=[1/len(base.cells)]*len(base.cells)
                for i,event in enumerate(h):
                    if (k,i) in erase:event=erase[k,i]
                    w=base.update(base.cells,w,event)
                weights.append(w)
            sequence=[]
            for row in entries:
                i=row['index']
                q=row['plan']['reference']
                order=[(i-32+t)%n for t in range(n)]
                rates=[price(base.forecast(base.cells,w)[1+q[k]['first']]) for k,w in enumerate(weights)]
                pick=next((k for k in order if rates[k]>=max(rates)-1e-10),None) if max(rates)>1e-10 else None
                sequence.append(pick)
                for k,f in enumerate(row['facts']):
                    role=q[k]['first']^int(f['draw']>=HI)
                    y=f['hit'] if role==f['chosen'] else f['inspected']
                    weights[k]=base.update(base.cells,weights[k],4+2*role+int(y))
            return sequence
        def reward(k,t):
            if k is None:return 0
            first=entries[t]['plan']['reference'][k]['first']
            x=streams[k]['values'][48+t]
            return 105*int(x[first]>1000 and x[1-first]<=1000 and LO<=streams[k]['draws'][48+t][1]<HI)-4
        a=run({})
        b=run({(k,i):code for k,i,code,_ in extras})
        assert a==[x['plan']['retain'] for x in entries]
        assert b==[x['plan']['mask'] for x in entries]
        divergences=[t for t in range(48) if a[t]!=b[t]]
        limit=next(x for x in read('limit') if x['panel']==j and x['allowance']==105)
        accepted=[t for t,e in enumerate(limit['events']) if e['receipt']['selected']!=b[t]]
        for name in controls:
            if name=='limit':chosen=accepted
            elif name=='sameCount':chosen=divergences[:len(accepted)]
            elif name=='sameEnd':chosen=divergences[-len(accepted):] if accepted else []
            elif name=='all':chosen=divergences
            else:chosen=divergences[:int(name[5:])]
            delta=[reward(a[t],t)-reward(b[t],t) for t in chosen]
            controls[name].append(dict(changes=len(chosen),delta=sum(delta)/10,
                                       minPrefix=min(sum(delta[:m]) for m in range(len(delta)+1))/10))
        for k,i,code,z in extras:
            x=run({(k,i):code})
            delta=sum(reward(a[t],t)-reward(x[t],t) for t in range(48))
            deletions.append(dict(panel=j,index=i,stream=k,observed=z,
                              changes=sum(r!=s for r,s in zip(a,x)),net=delta/10))
        for k in range(n):
            x=run({(h,i):code for h,i,code,_ in extras if h==k})
            delta=sum(reward(a[t],t)-reward(x[t],t) for t in range(48))
            groups.append(dict(panel=j,stream=k,net=delta/10))
    summary={k:dict(changes=sum(x['changes'] for x in v),net=fsum(x['delta'] for x in v),
                    worst=min(x['minPrefix'] for x in v)) for k,v in controls.items()}
    assert len(deletions)==read('value')['summary']['disclosed']
    assert summary['all']['net']==read('results')['paired']
    assert summary['limit']['net']==read('safe')['logical']
    assert controls['limit']==controls['sameCount']
    stats=dict(positive=sum(x['net']>0 for x in deletions),negative=sum(x['net']<0 for x in deletions),
        changed=sum(bool(x['changes']) for x in deletions))
    print(summary,stats)
    return dict(exploratory=True,summary=summary,stats=stats,controls=controls,deletions=deletions,groups=groups)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    emit('attribution',replay())
