"""Additional analysis. An offer is randomized once for both role orders.
The estimand is a four-task contrast at behavior histories. The fixed action
tape and all file revisions may be conditioned on, never the next offer coin.
No unselected outcome enters estimate(). Intervals are fixed-horizon only.
"""
from math import fsum,sqrt,log
from collections import defaultdict
from reference import read,check
from score import verify

def estimate(blocks,target):
    # Score the target against the conditional behavior *distribution*.
    # Predicted values are control variates and must be fixed before disclosure.
    sums=[]
    spans=[]
    limits=[0.,0.]
    deterministic=0
    for group in blocks:
        assert len(group)==2
        contribution=span=0.
        for row in group:
            q=row['offer']
            p=q['probabilities']['observe']
            assert p in (.125,.875)
            a=int(q['read'])
            y=row['observed']+.4*a
            assert -8.8000000001<=y<=33.2000000001
            d=(int(q['greedy']) if target=='greedy' else int(target=='observe'))-p
            m=[10.5*q[k]-8.8 for k in ('stop','hits')]
            assert all(-8.8<=x<=33.2 for x in m)
            if all(b['rank']==q['preferred'] for b in q['branches']):
                # Locked rank, common action draws. Both arms necessarily
                # obtain identical gross rewards, irrespective of the missing file.
                contribution-=d*.4
                limits[0]-=d*.4
                limits[1]-=d*.4
                deterministic+=1
                continue
            residual=(y-m[a])/(p if a else p-1)
            contribution+=d*(m[1]-m[0]-.4+residual)
            # Range width over the two possible coins, conditional on files,
            # action tape and previous offers. The missing potential outcome
            # is only bounded, never supplied by the evaluation oracle.
            span+=abs(d)*max(abs((z-m[1])/p+(z-m[0])/(1-p)) for z in (-8.8,33.2))
            endpoints=[d*((y-z if a else z-y)-.4) for z in (-8.8,33.2)]
            limits[0]+=min(endpoints)
            limits[1]+=max(endpoints)
        sums.append(contribution)
        spans.append(span)
    n=len(blocks)*2
    # Do not use a data-dependent Hoeffding scale. Select the exponential
    # parameter from the fixed sample size and the known return range only.
    # Simultaneous 95% over the three two-sided, fixed-endpoint contrasts.
    lam=sqrt(8*log(6/.05)/len(blocks))/(2*42*8)
    radius=(log(6/.05)/lam+lam*fsum(v*v for v in spans)/8)/n
    center=fsum(sums)/n
    bounds=[x/n for x in limits]
    interval=[max(bounds[0],center-radius),min(bounds[1],center+radius)]
    return dict(observations=n,draws=len(blocks),invariant=deterministic,
        dr=center,rangeOnly=bounds,radius=radius,intersection=interval if interval[1]>=interval[0] else None)

def grade():
    tapes={x['key']:x for x in read('protocol')['cases']}
    groups=defaultdict(list)
    rows=[]
    for s in read('credit')['series']:
        c=tapes[s['key']]
        for r in s['events']:
            q=r['context']['offer']
            assert q['draw']==c['coins'][(r['i']-31)//4]
            row=dict(offer=q,observed=r['observed'])
            groups[(s['source'],c['repeat'],r['i'])].append(row)
            rows.append(r)
    estimates={}
    for name in ('stop','observe','greedy'):
        x=estimate(list(groups.values()),name)
        # Evaluation only, after estimation. Compare to known fixed-file
        # responses. This quantity uses the oracle, and cannot be deployed.
        def value(r):
            q=r['context']['offer']
            target=int(q['greedy']) if name=='greedy' else int(name=='observe')
            return (target-q['probabilities']['observe'])*r['actual']
        exact=fsum(map(value,rows))/len(rows)
        assert x['rangeOnly'][0]-1e-9<=exact<=x['rangeOnly'][1]+1e-9
        estimates[name]=dict(**x,oracle=exact)
    # A constant outcome and a change in the candidate order. Verify unbiased
    # contrasts by exact enumeration of the single shared randomization cell.
    for p in (.125,.875):
        q=dict(probabilities={'observe':p},greedy=p>.5,preferred=0,branches=[{'rank':1}],stop=1.,hits=3.)
        est=[]
        for a in (False,True):
            r=dict(offer=dict(q,read=a),observed=-9.2 if a else 33.2)
            est.append(estimate([[r,r]],'observe')['dr'])
        check(p*est[1]+(1-p)*est[0],(1-p)*(-42.4))
    return dict(scope='local conditional expectation under fixed paired tapes, no policy claim',
                familyAlpha=.05,estimates=estimates)

if __name__=='__main__':
    x=grade()
    print(x['estimates'])
    verify('uncertainty',x)
