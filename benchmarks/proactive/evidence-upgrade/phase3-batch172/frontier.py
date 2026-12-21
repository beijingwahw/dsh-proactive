"""Post-hoc value of a perfect file audit. No additional native read or policy credit.
A clairvoyant verifier can choose which missing bits to reveal. This lower
bounds the number of reads needed on this fixed path, not on a new policy path.
"""
from itertools import combinations,product
from math import fsum
import json,sys
from score_excursion import HERE,read,trace,check,emit
from excursion_oracle import matches,outcome


def truth(c,i):return 2*int(c['values'][i][0]<=1000)+int(c['values'][i][1]<=1000)


def component(t,c,j,i):
    opening,closing=t['days'][i:i+2]
    w=json.loads(opening['admission'])['plan']['window']
    close=json.loads(closing['admission'])['plan']['window']
    f,g=opening['windows'][j]['fact'],closing['windows'][j]['fact']
    a,b=w['assignment']['actions'][j],close['assignment']['actions'][j]
    actions=[w[k]['candidates'][w[k]['chosen']]['actions'][j] for k in ('direct','paired')]
    table=w['paired']['tables'][j]
    def branch(z,y,act):
        r,_,v=outcome(z,act,f['draw'])
        possible=[x for x in range(4) if matches(x,act,r)]
        dist=[fsum(table[x][k] for x in possible) for k in range(4)]
        next_action=int(dist[1]>dist[2]+1e-12*fsum(dist))
        if act==a:assert next_action==b
        return v+outcome(y,next_action,g['draw'])[2]
    possibilities={}
    for z,y in product(range(4),repeat=2):
        if not matches(z,a,f) or not matches(y,b,g):continue
        key=tuple(int(bit) for bit in f'{z:02b}{y:02b}')
        possibilities[key]=branch(z,y,actions[1])-branch(z,y,actions[0])
    assert possibilities
    actual=tuple(int(bit) for d in (i,i+1) for bit in f'{truth(c,d):02b}')
    assert actual in possibilities
    unknown=[idx for idx in range(4) if len({x[idx] for x in possibilities})>1]
    assert len(unknown)<=2 and len(possibilities)==2**len(unknown)
    widths=[]
    for price in range(len(unknown)+1):
        for subset in combinations(unknown,price):
            possible=[v for row,v in possibilities.items() if all(row[k]==actual[k] for k in subset)]
            endpoints=(min(possible),max(possible))
            widths.append((price,*endpoints))
    full=closing['state']['evidence']['streams'][j]
    assert widths[0][1:]==(full['total']['lower'],full['total']['upper'])
    assert widths[-1][1:]==(possibilities[actual],)*2
    # How many single-bit choices can shrink the current width, regardless
    # of the answer? This does not assume knowledge of the hidden truth.
    def spread(xs):return max(xs)-min(xs)
    original=spread(list(possibilities.values()))
    worst=min((max(spread([v for x,v in possibilities.items() if x[l]==u]) for u in (0,1))
               for l in unknown),default=original)
    return widths,possibilities[actual],int(worst<original)


def frontier(components):
    # A state stores the best obtainable lower end, best upper end, and
    # minimum width separately. Their optimizers need not coincide.
    states={0:(0,0,0)}
    actual=0
    for choices,payoff,_ in components:
        actual+=payoff
        nxt={}
        for spent,(lower,upper,width) in states.items():
            for cost,lo,hi in choices:
                k=spent+cost
                candidate=(lower+lo,upper+hi,width+hi-lo)
                if k in nxt:
                    l,h,w=nxt[k]
                    candidate=(max(candidate[0],l),min(candidate[1],h),min(candidate[2],w))
                nxt[k]=candidate
        states=nxt
    assert all(lo<=actual<=hi and width>=0 for lo,hi,width in states.values())
    assert states[max(states)]==(actual,actual,0)
    bestWidth=min(i for i,(_,_,w) in states.items() if w==0)
    sign=min((i for i,(l,h,_) in states.items() if l>0 or h<0),default=None)
    assert (sign is None)==(actual==0)
    return dict(total=actual/10,lower=states[0][0]/10,upper=states[0][1]/10,
        minReadsForDirection=sign,minReadsForExact=bestWidth,
        informative=sum(x[2] for x in components),uncertain=sum(x[0][0][1]!=x[0][0][2] for x in components),
        bestWidth=[states[i][2]/10 for i in range(bestWidth+1)])


def main():
    cases=read('inputs')['cases']
    report=[]
    for k in range(4):
        trial=trace(k,'random')
        active=trace(k,'adaptive')
        for x,y in zip(active['days'][64:],trial['days'][64:],strict=True):
            assert json.loads(x['admission'])['plan']['window']==json.loads(y['admission'])['plan']['window']
            assert x['state']==y['state']
            for u,v in zip(x['windows'],y['windows'],strict=True):
                for key in ('hit','chosen','draw','inspected'):assert u['fact'][key]==v['fact'][key]
        rows=[]
        pool=[]
        for i in range(64,96,2):
            pool.extend(component(trial,c,j,i) for j,c in enumerate(cases[k::4]))
            r=frontier(pool)
            observed=trial['days'][i+1]['state']['interval']
            assert r['lower']==observed['lower']/10 and r['upper']==observed['upper']/10
            rows.append(dict(day=i+1,**r))
        report.append(rows)
        print('Panel',k,rows[-1])
    prefixes=[r for group in report for r in group[:-1]]
    counts=[sum(r['minReadsForDirection'] is not None and r['minReadsForDirection']<=n for r in prefixes)
            for n in range(17)]
    print('Perfect-information sign certificates on 60 nonterminal prefixes',counts)
    emit('frontier',dict(postHoc=True,deployed=False,extraReadsPaid=0,unusedTestReads=0,
         measure='separate upper envelope for each prefix and budget, not a feasible shared policy',
         directionsByExtraBudget=counts,panels=report))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
