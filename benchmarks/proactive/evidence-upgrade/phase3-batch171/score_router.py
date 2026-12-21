"""Independent scoring. No native actions or counterfactual IPS claims."""
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from math import fsum,log
import gzip,json,sys
from record import HERE
BASE=HERE.parent
SRC=BASE/'phase3-batch170'
sys.path.insert(0,str(SRC))
from corpus import read,sha as filehash
from transition_oracle import initial,update,solve,check,old,HI,LO,UTILITY,sha,PRIOR,fit

BATCHES=[155,156,158,159,160,162,163,164,165,166,167,168,169,170]
ROUTES=['mixture','direct','paired','equal']


def execute(cases,i,actions):
    out=[]
    for c,a in zip(cases,actions,strict=True):
        z=[0<=v<=1000 for v in c['values'][i]]
        u=c['draws'][i][1]
        f=a%2
        ref=f^int(u>=HI)
        take=f^int(u>=(LO if a>=2 and not z[f] else HI))
        sample=dict(role=ref,hit=z[ref],disclosed=z[1-ref] if a>=2 and take!=f else None)
        out.append((sample,int(z[take]),2*int(z[0])+int(z[1])))
    return out


def prefix(cases,tape):
    states=old.start(len(cases))
    memory=[initial('temporal')]*len(cases)
    history=[]
    spent=0
    for i in range(64):
        orders=[c['swaps'][i] if i<32 else 0 for c in cases]
        p=old.plan(states,'window',i,orders,spent,tape[i],False)
        a=[q['first']+2*int(p['selected']==j) for j,q in enumerate(p['quotes'])]
        obs=[s for s,_,_ in execute(cases,i,a)]
        history.append(obs)
        states=old.learn(states,'window',i,obs)
        memory=[update('temporal',m,s) for m,s in zip(memory,obs,strict=True)]
        spent+=int(p['selected'] is not None)
    assert spent==16
    return memory,history


def verify(arg):
    batch,k,raw=arg
    row=json.loads(raw)
    folder=BASE/f'phase3-batch{batch}'
    cfg=read(folder/'protocol.json')
    data=read(folder/'inputs.json')
    assert filehash(folder/'protocol.json')==data['protocol']
    assert row['scope']==sha([filehash(folder/'inputs.json'),batch,k])
    assert (batch,k,list(row['records']))==(row['batch'],row['k'],ROUTES)
    cases=data['cases'][k::4]
    n=len(cases)
    seed,history=prefix(cases,cfg['tapes'][k])
    result={}
    for route,days in row['records'].items():
        assert len(days)==32
        d,p=seed,seed
        # Track products, independently of the TS loss-difference update.
        evidence=[[1.,1.,1.] for _ in cases]
        used=False
        head=sha(['inspection-memory-router.v1',PRIOR,row['scope'],route,history])
        sums=Counter(dict(tasks=32*n,hits=0,late=0,directHits=0,integrated=0.,reads=0,visible=0,
                          brier=0.,referenceNLL=0.,logBoundExcess=0.))
        for i,r in enumerate(days,64):
            assert r['previous']==head
            def marginal(m):return list(map(fsum,zip(*m)))
            forecasts=[]
            experts=[]
            for x,y,(u,v,_) in zip(d,p,evidence,strict=True):
                direct,paired=marginal(x),marginal(y)
                w={'mixture':v/(u+v),'equal':.5,'direct':0.,'paired':1.}[route]
                experts.append(dict(weight=w,direct=direct,paired=paired))
                forecasts.append([(1-w)*a+w*b for a,b in zip(direct,paired,strict=True)])
            check(r['experts'],experts)
            check(r['forecasts'],forecasts)
            # The one-step values require only the current marginal.
            tables=[[[prob/4]*4 for prob in q] for q in forecasts]
            menu=solve(tables,1,not used,False,(i-32)%n)
            move=menu['candidates'][menu['chosen']]
            check(r['offers'],[c['now'] for c in menu['candidates']])
            assert r['chosen']==menu['chosen'] and r['probabilities']==menu['probabilities']
            assert r['actions']==move['actions']
            paid=move['selected'] is not None
            assert not (used and paid)
            used=not i%2 and paid
            assert r['status']['cursor']==i+1 and r['status']['used']==used
            sums['reads']+=paid
            direct_next,paired_next=[],[]
            outcomes=execute(cases,i,r['actions'])
            facts=[]
            for j,(s,hit,z) in enumerate(outcomes):
                draw=cases[j]['draws'][i][1]
                a=r['actions'][j]
                first=a%2
                inspected=bool(z & (2>>first)) if a>=2 else None
                chosen=first^int(draw>=(LO if inspected is False else HI))
                facts.append(dict(draw=draw,chosen=chosen,hit=bool(hit),inspected=inspected))
                role=s['role']
                def probability(q):
                    return fsum(v for a,v in enumerate(q) if bool(a & (2>>role))==s['hit'])
                wd,wp,wm=evidence[j]
                q=r['forecasts'][j]
                wd*=probability(experts[j]['direct'])
                wp*=probability(experts[j]['paired'])
                # For all routes, the shadow mixture must have the exact same comparator path.
                wm*=probability(q) if route=='mixture' else (wd+wp)/sum(evidence[j][:2])
                assert abs(log(wm)-log((wd+wp)/2))<1e-9
                excess=-log(wm)-min(-log(wd),-log(wp))
                assert excess<=log(2)+1e-9
                sums['logBoundExcess']=max(sums['logBoundExcess'],excess)
                evidence[j]=[wd,wp,wm]
                check(r['status']['losses'][j],dict(direct=-log(wd),paired=-log(wp),mixture=-log(wm)))
                direct_next.append(update('temporal',d[j],dict(s,disclosed=None)))
                paired_next.append(update('temporal',p[j],s))
                sums.update(dict(hits=hit,directHits=int(s['hit']),late=hit*int(i>=80),
                    integrated=UTILITY[r['actions'][j]][z],visible=int(s['disclosed'] is not None),
                    brier=fsum((x-int(a==z))**2 for a,x in enumerate(q)),referenceNLL=-log(probability(q))))
            head=sha([head,dict(key=r['key'],facts=facts),r['status']['losses']])
            assert r['status']['head']==head
            d,p=direct_next,paired_next
        assert sums['reads']<=16
        sums['tenths']=105*sums['hits']-22*sums['tasks']-4*sums['reads']
        result[route]=dict(sums)
    return result


def main():
    assert fit()==PRIOR==read(SRC/'prior.json')
    with gzip.open(HERE/'paths.jsonl.gz','rb') as f:
        args=[(b,k,next(f)) for b in BATCHES for k in range(4)]
        assert not f.read()
    with ProcessPoolExecutor(4) as workers:
        panels=list(workers.map(verify,args))
    def totals(rows,m):
        items=[x[m] for x in rows]
        total={k:round(fsum(x[k] for x in items),10) for k in items[0]}
        total['logBoundExcess']=max(x['logBoundExcess'] for x in items)
        for k in ('brier','referenceNLL'):total[k]/=total['tasks']
        total['logical']=total.pop('tenths')/10
        return total
    batches={str(b):{m:totals(panels[4*i:4*i+4],m) for m in ROUTES} for i,b in enumerate(BATCHES)}
    # Reconcile both fixed controls against the separate B170 decomposition.
    prior=read(SRC/'factorial.json')
    for m,label in [('direct','myopicDirect'),('paired','myopicWrite')]:
        for key in ('hits','logical','reads','integrated'):
            assert abs(batches['170'][m][key]-prior['totals'][label][key])<1e-7
    pooled={m:totals(panels,m) for m in ROUTES}
    for m,s in pooled.items():print(m,s)
    results={}
    for m in ROUTES[1:]:
        diff=[round(x['mixture']['logical']-x[m]['logical'],6) for x in batches.values()]
        results[m]=dict(logical=round(fsum(diff),6),wins=sum(v>0 for v in diff),losses=sum(v<0 for v in diff),byBatch=diff)
        print(m,results[m])
    report=dict(postHoc=True,native=False,metered=False,promotion=False,
        offPolicy='unidentified from deterministic acquisition logs',pooled=pooled,batches=batches,comparisons=results)
    if sys.argv[1:]==['--record']:
        with (HERE/'result.json').open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(HERE/'result.json'),report)


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
