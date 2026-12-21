"""Fit frozen four-window contrasts on disjoint historical series.
Actions only see their own labels. The environment alone reads both files.
"""
from pathlib import Path
from math import fsum
import hashlib, json, sys, importlib.util

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('base',HERE.parent/'phase3-batch137'/'verify.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
worlds=v.old.states(False)
H,L,G=v.H,v.L,v.GRID
TOL=1e-12


def observe(y,k,paid,draw):
    picked=k if draw<G*(L if paid and not y[k] else H) else k^1
    labels=[x if j==picked or paid and j==k else None for j,x in enumerate(y)]
    return labels,int(not y[picked])


def trajectory(y,draws,phase,ref,mass):
    def advance(t,model,first=None,forgive=False):
        state,w,remaining=model
        q=v.old.predictor(worlds,w)
        rate=lambda k:q[3]+H*q[2-k]+(1-H)*q[1+k]
        rival=v.first(q,ref)
        gain=rate(rival)-rate(ref)
        stay=v.first(v.old.predictor(worlds,state['states'][0]),ref)
        cell=int(gain+TOL>=.05)+int(gain+TOL>=.15)+3*int(stay!=ref)
        paid=t%4==phase
        eligible=bool(not paid and remaining and rival!=ref)
        k=int(draws[28+t//4]>=G//2) if paid else ref
        if first is not None:
            assert eligible
            k=first
        elif eligible and gain-.1*(1-rate(rival))>TOL:k=rival
        labels,miss=observe(y[t],k,paid,draws[12+t])
        child=state.copy()
        _,p=v.step(worlds,child,labels)
        charge=miss*int(not paid and k!=ref and not forgive)
        # Count contrasts as integers. Integration multiplies by 2H-1.
        value=0 if paid else int(y[t][k])-int(y[t][ref])
        return (child,p,remaining-charge),value,cell if eligible else None
    model=(v.init('reserve',mass),mass,4)
    for t in range(13):
        child,_,cell=advance(t,model)
        if cell is not None:
            def branch(role,free):
                m,now,_=advance(t,model,role,free)
                tail=0
                for j in range(t+1,t+4):
                    m,r,_=advance(j,m)
                    tail+=r
                return now,tail
            _,base=branch(ref,False)
            now,feedback=branch(ref^1,True)
            _,actual=branch(ref^1,False)
            yield [t,cell,now,feedback-base,actual-feedback]
        model=child


def fit():
    raw=(HERE/'corpus.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()=='5f7b6190f470abf5a027d1e6ced7db557a9ff9f8e7f7c2b502405a45aa7ac398'
    events=[]
    for i,src in enumerate(json.loads(raw)):
        dates=src['archive']
        assert len(dates)==36 and dates[-1][0]<='2026-10-08'
        for rep in range(2):
            seed=json.dumps(['b139-fit',src['batch'],src['index'],rep],separators=(',',':')).encode()
            rawdraw=hashlib.shake_256(seed).digest(32*6)
            tape=[int.from_bytes(rawdraw[j:j+6],'big') for j in range(0,192,6)]
            for mirror,roles in enumerate([(1,2),(2,1)]):
                den=[sum(sorted(day[j] for day in dates[:8])[3:5]) for j in roles]
                y=[[day[j]*2000//d<=1000 for j,d in zip(roles,den)] for day in dates[8:]]
                w=[1/75]*75
                for j in range(12):
                    k=v.first(v.old.predictor(worlds,w))
                    labels,_=observe(y[j],k,j%4==0,tape[j])
                    w=v.old.posterior(worlds,w,labels)
                ref=v.first(v.old.predictor(worlds,w))
                for phase in range(4):
                    for row in trajectory(y[12:],tape,phase,ref,w):
                        events.append([i,rep,mirror,phase,*row])
    table=[]
    for cell in range(6):
        subset=[e for e in events if e[5]==cell]
        by=[]
        for source in sorted({r[0] for r in subset}):
            group=[r for r in subset if r[0]==source]
            by.append([(2*H-1)*sum(r[k] for r in group)/len(group) for k in (6,7,8)])
        n=len(by)
        def lo(k):
            values=[fsum(r[:k]) for r in by]
            return (fsum(values)-max(values))/(n-1) if n>=6 else None
        mean=[fsum(row[j] for row in by)/n for j in range(3)] if n else None
        table.append(dict(sources=n,events=len(subset),mean=mean,calibrated=lo(3),
            now=lo(1),ignoreCost=lo(2),pooled=fsum(mean) if n>=6 else None))
    return dict(table=table,events=events)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=fit()
    out=HERE/'fit.json'
    if sys.argv[1:]==['--record']:
        with out.open('x',encoding='utf8',newline='\n') as f:json.dump(result,f,separators=(',',':'),allow_nan=False)
    else:
        assert not sys.argv[1:]
        v.check(json.loads(out.read_bytes()),result)
    print(hashlib.sha256(out.read_bytes()).hexdigest(),len(result['events']))
    for idx,row in enumerate(result['table']):print(idx,row)
