"""Independent randomization calculation, native outcome check and gate decision."""
from grade import read,trace,check,emit,GRID,HI,LO
from math import comb
from collections import Counter
from itertools import product
def radius(a,b):
    # Sum of a unit signs and k double signs. k is unknown and fixed.
    def quantile(k):
        hist=Counter()
        for j in range(a+1):
            for l in range(k+1):
                hist[abs(2*j-a+4*l-2*k)]+=comb(a,j)*comb(k,l)
        assert sum(hist.values())==2**(a+k)
        covered=0
        for v in sorted(hist):
            covered+=hist[v]
            if 20*covered>=19*2**(a+k):return v
        raise AssertionError('invalid quantile')
    return max(quantile(k) for k in range(b+1))

def test():
    # Independently enumerate all potential labels, both assignments and
    # their signed estimation errors. Costs are known before assignment.
    for x,y in product((None,0,1),repeat=2):
        errors=[]
        for A in [0,1]:
            def estimate(paid,v):
                return 0 if v is None else 1+2*paid*(2*v-1)
            errors.append(estimate(A,x)-estimate(1-A,y)-2*((x or 0)-(y or 0)))
        assert sum(errors)==0
        assert abs(errors[0])==(int(x is not None)+int(y is not None) if x==y or None in (x,y) else 0)
    for a,b in product(range(6),repeat=2):
        r=radius(a,b)
        for k in range(b+1):
            samples=[sum(x[:a])+2*sum(x[a:]) for x in product([-1,1],repeat=a+k)]
            assert 20*sum(abs(x)>r for x in samples)<=len(samples)

def calculate():
    test()
    output=read('estimate')
    s=read('scores')
    logs=read('logs')
    assert len(logs)==len(output['rows'])==192
    a=b=half=cost=low=high=count=0
    weights={'retain':[],'mask':[]}
    outcomes=[]
    for log,r in zip(logs,output['rows'],strict=True):
        p=log['plan']
        assert r['key']==log['key'] and p['probabilities']==r['behavior']
        assert r['panel']==log['panel'] and r['index']==p['index']==log['index']
        sel=p['selected']
        def arm(j):return 0 if j is None else 1+j
        assert r['action']==arm(sel)
        eligible=[]
        for j,f in enumerate(log['facts']):
            role=p['quotes'][j]['first']^int(f['draw']>=HI)
            miss=f['chosen']!=role or not f['hit']
            if miss and LO<=f['draw']<HI:eligible.append(j)
        gain=int(sel in eligible and log['facts'][sel]['hit'])
        payoff=105*gain-4*int(sel is not None)
        assert r['reward']==payoff/10
        outcomes.append(payoff)
        diff=p['retain']!=p['mask']
        count+=int(diff)
        options=sum(int(p[t] in eligible) for t in weights) if diff else 0
        a+=int(options==1)
        b+=int(options==2)
        contributions=[]
        for t in weights:
            j=p[t]
            assert r[t]==arm(j) and r['behavior'][arm(j)]>0
            w=int(j==sel)*(2 if diff else 1)
            weights[t].append(w)
            known=j==sel or j not in eligible
            endpoint=gain if j==sel else 0
            value=0 if j not in eligible else 1+w*(2*gain-1)
            contributions.append((value,endpoint,endpoint+int(not known),int(j is not None)))
        u,v=contributions
        half+=u[0]-v[0]
        low+=u[1]-v[2]
        high+=u[2]-v[1]
        cost+=4*(u[3]-v[3])
        assert r['halfHits']==u[0]-v[0] and r['low']==u[1]-v[2] and r['high']==u[2]-v[1]
    q=radius(a,b)
    assert (a,b,count,q)==(output['single'],output['double'],output['disagreements'],output['radius'])
    for t,w in weights.items():
        assert 0<=min(w)<=max(w)<=2
        total=sum(w)
        ess=total**2/sum(x*x for x in w) if total else 0.
        check(output[t],dict(weight=total,ess=ess,maximum=max(w),ips=sum(x*y for x,y in zip(w,outcomes))/10 if ess>=64 else None))
    bound=[(105*x-cost)/10 for x in (low,high)]
    center=(105*half-2*cost)/20
    interval=[max(bound[0],center-q*5.25),min(bound[1],center+q*5.25)]
    check(output['feasible'],bound)
    valid=min(output[t]['ess'] for t in weights)>=64 and interval[0]<=interval[1]
    check(output['interval'],interval if valid else None)
    check(output['estimate'],center if valid else None)
    assert output['verdict']==('unidentified' if not valid else 'positive' if interval[0]>0 else 'negative' if interval[1]<0 else 'inconclusive')
    # Open alternate arms only after the behavior-only result is fixed.
    fixed=[]
    for k in range(4):
        runs={m:trace(k,m)['days'] for m in ['expiry-random','expiry','expiry-mask']}
        for i in range(96):
            sub=[days[i] for days in runs.values()]
            plans=[json.loads(day['admission'])['plan'] for day in sub]
            common=['survival','alpha','paired','raw','reference','quotes','direct','orders','ordering','model','candidates','mask','retain','coin']
            for f in common:assert all(p[f]==plans[0][f] for p in plans)
            for f in ('updates','weights','directWeights'):assert all(d['state'][f]==sub[0]['state'][f] for d in sub)
            if i<48:continue
            line=output['rows'][48*k+i-48]
            def rescues(day):
                return sum(int(w['fact']['hit'])-int(s['hit']) for w,s in zip(day['windows'],day['state']['samples'],strict=True))
            actual=rescues(sub[1])-rescues(sub[2])
            assert line['low']<=actual<=line['high']
            if actual:fixed.append(dict(panel=k,index=i,delta=actual,retain=plans[0]['retain'],mask=plans[0]['mask']))
    pooled=s['pooled']
    keep=pooled['expiry']
    contrasts={m:{x:round(keep[x]-v[x],8) for x in ('hits','last','logical','late','net','rescueBrier','jointBrier','combined','collectHits')}
               for m,v in pooled.items() if m not in ('expiry','expiry-random')}
    actual=contrasts['expiry-mask']['logical']
    assert sum(x['delta'] for x in fixed)==contrasts['expiry-mask']['hits']
    linked=read('linked')
    assert linked['isolated']['range']==bound
    for v in linked.values():assert v['range'][0]<=actual<=v['range'][1]
    gates={'positiveLower':valid and interval[0]>0,'ess':valid,'streams':len(s['overlap'])>=5,'late':contrasts['expiry-mask']['late']>0}
    for m in ('expiry-clock','expiry-ttl','expiry-early','expiry-limit','expiry-always','expiry-single','expiry-shuffle'):
        gates[m+'.late']=contrasts[m]['late']>0
    for m in contrasts:
        for field in ('logical','net'):gates[m+'.'+field]=contrasts[m][field]>0
    out=dict(deploy=False,gates=gates,passed=all(gates.values()),contrasts=contrasts,disagreements=count,
        randomized=output['interval'],estimate=output['estimate'],paired=actual,linked=linked['all']['range'],
        wins=sum(x['delta']>0 for x in fixed),losses=sum(x['delta']<0 for x in fixed),changes=fixed)
    print('Failures',[k for k in gates if not gates[k]],'estimate',out['estimate'],'95%',out['randomized'],'native',actual,
          'wins',out['wins'],'losses',out['losses'],'linked',out['linked'])
    return out

if __name__=='__main__':
    import json
    if not __debug__:raise RuntimeError('assertions required')
    emit('results',calculate())
