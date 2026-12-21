"""Exploratory mechanism diagnosis on already used immutable inputs.
The purchase rule always proposes both uses. Mask a channel only after paying.
Recompute each subsequent offer on that arm's own observed history."""
from grade_renewal import read,trace,emit
from renewal_oracle import Renewal,start,observation,check,sha,UTILITY,LIMIT
from itertools import product
from math import fsum
import json

def replay(k,t,cases,write,release):
    scope=t['protocol']
    streams=t['cfg']['streams']
    states=start(len(cases))
    for s,w in zip(states,t['audit']['spec']['weights'],strict=True):
        s['allocation']=w
    r=Renewal('duration',t['audit']['proof']['decision'],states,scope,streams)
    hits=0
    delta=0
    spent=0
    path=[]
    values=[]
    for i in range(64,96):
        req=r.offer()
        q=req['next']
        answer=None
        if q:
            assert q['index']<i
            value=cases[q['stream']]['values'][q['index']][1-q['role']]
            answer=dict(operation=q['operation'],revision=q['revision'],qualifies=value<=1000)
            mass,before=r.w,r.floor
            r.accept(q,answer)
            if not write:r.w=mass
            if not release:r.floor=before-4
            spent+=1
            delta-=4
        assert r.floor>=-LIMIT
        action=r.choose(r.bids(r.w),r.floor)
        if write and release:
            day=t['days'][i]
            p=json.loads(day['admission'])['plan']
            check(day['request'],req)
            assert p['selected']==action and answer==day['witness']
            assert sha(list(map(list,r.w)))==p['model']
        samples=[]
        facts=[]
        for j,c in enumerate(cases):
            state=[v<=1000 for v in c['values'][i]]
            d=c['draws'][i][1]
            f=r.first[j]
            paid=j==action
            role,hit,probe=observation(state,d,f,paid)
            ref,ok,_=observation(state,d,f,False)
            baseline=observation(state,d,f,j==r.b)[1]
            samples.append(dict(role=ref,hit=ok,disclosed=state[1-ref] if paid and role!=f else None))
            facts.append(dict(chosen=role,hit=hit,inspected=probe,draw=d))
            hits+=hit
            delta+=105*(hit-baseline)
            values.append(UTILITY[f+2*paid][2*int(state[0])+int(state[1])])
        states,bound=r.settle(states,samples,action,facts)
        assert -LIMIT<=bound['floor']<=delta and spent==r.used<=2
        if write and release:
            check(day['state']['bound'],bound)
            assert sha(list(map(list,r.w)))==day['state']['weights']
        path.append(dict(index=i,query=q and q['index'],chosen=action,lower=bound['floor']/10))
    return dict(hits=hits,audits=spent,logical=(105*hits-22*32*len(cases)-4*(32+spent))/10,
                integrated=round(fsum(values)-.4*spent,8),vsFrozen63=delta/10,path=path)

def main():
    data=read('inputs')
    native=read('native')
    rows=[]
    for k in range(4):
        t=trace(k,'duration')
        panel={}
        for write,release in product([False,True],repeat=2):
            name=['neither','release','update','both'][2*write+release]
            stats=replay(k,t,data['cases'][k::4],write,release)
            for field in ('hits','logical','integrated','audits'):
                if write and release:assert abs(stats[field]-native['panels'][k]['duration'][field])<1e-7
            panel[name]=stats
        rows.append(panel)
    totals={name:{key:round(fsum(row[name][key] for row in rows),8) for key in ('hits','audits','logical','integrated','vsFrozen63')}
            for name in panel}
    print(totals)
    emit('ablation',dict(postHoc=True,native=False,pooled=totals,panels=rows))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
