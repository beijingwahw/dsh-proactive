"""Post-hoc ordered policy substitutions on fixed, exogenous inputs only."""
from collections import Counter
import json
from score_window import read,trace,emit
from window_oracle import start,learn,solve,LO,HI,sha,check

TOL=1e-10


def simulate(case,initial,limit,keep=False,reference=None):
    states=initial
    used=False
    values=[]
    decisions=[]
    for i in range(64,96):
        opening=i%2==0
        forward=opening and (i-64)//2<limit
        weights=[states[0]['allocation']]
        menu=solve(weights,2 if forward else 1,not used,True,0)
        items=menu['candidates']
        idx=menu['chosen']
        if forward:
            greedy=solve(weights,1,True,True,0)['chosen']
            gap=max(c['value'] for c in items)-items[greedy]['value']
            why='agree' if idx==greedy else ('tie' if gap<=TOL else 'strict')
            if keep and gap<=TOL:idx=greedy
            decisions.append(dict(day=i,why=why,action=items[idx]['actions'][0],
                baseline=items[greedy]['actions'][0],gain=gap,advantage=menu['advantage']))
        k=items[idx]['actions'][0]
        first=k%2
        paid=k>=2
        assert not (used and paid)
        used=opening and paid
        z=[v<=1000 for v in case['values'][i]]
        draw=case['draws'][i][1]
        ref=first^int(draw>=HI)
        chosen=first^int(draw>=(LO if paid and not z[first] else HI))
        samples=[dict(role=ref,hit=z[ref],disclosed=z[1-ref] if paid and chosen!=first else None)]
        states=learn(states,'window',i,samples)
        values.append(105*int(z[chosen])-22-4*int(paid))
        if reference is not None:
            day=reference['days'][i]
            p=json.loads(day['admission'])['plan']['window']
            check(p,menu)
            assert p['candidates'][p['chosen']]['actions']==[k]
            assert day['state']['samples']==samples and day['state']['weights']==sha([states[0]['allocation']])
            fact=day['windows'][0]['fact']
            assert fact['hit']==z[chosen] and fact['chosen']==chosen
    return values,decisions


def main():
    data=read('inputs')
    assert len(data['cases'])==4
    native=read('native')
    totals={k:Counter() for k in ('agree','tie','strict')}
    panels=[]
    for k,case in enumerate(data['cases']):
        w,m=trace(k,'window'),trace(k,'myopic')
        initial=start(1)
        for i,d in enumerate(w['days'][:64]):
            assert d['state']==m['days'][i]['state']
            initial=learn(initial,'window',i,d['state']['samples'])
        start_values,_=simulate(case,initial,0,reference=m)
        end_values,info=simulate(case,initial,16,reference=w)
        guarded,alt=simulate(case,initial,16,keep=True)
        for key,v in [('window',end_values),('myopic',start_values)]:
            assert sum(v)==round(10*native['panels'][k][key]['logical'])
        prev=start_values
        for j,r in enumerate(info):
            # A single first-day intervention, the suffix always acts myopically.
            # Identical interventions need no second simulation.
            if r['why']=='agree':current=prev
            else:
                current,prefix=simulate(case,initial,j+1)
                assert prefix[-1]['action']==r['action'] and prefix[-1]['why']==r['why']
            d=[x-y for x,y in zip(current,prev,strict=True)]
            assert not any(d[:2*j])
            delta=dict(today=d[2*j],tomorrow=d[2*j+1],later=sum(d[2*j+2:]),total=sum(d))
            r['effect']=delta
            totals[r['why']].update(delta,count=1)
            prev=current
        assert prev==end_values and sum(r['effect']['total'] for r in info)==round(10*native['paired'][k])
        panels.append(dict(substitutions=info,baseline=sum(start_values),window=sum(end_values),
            retain=sum(guarded),changes=sum(d['action']!=d['baseline'] for d in alt)))
    delta=sum(x['total'] for x in totals.values())
    assert delta==round(10*native['deltas']['myopic']['logical'])
    net=sum(p['retain']-p['baseline'] for p in panels)
    print('Tenths of a credit',dict(totals),'retain vs baseline',net)
    emit('attribution',dict(postHoc=True,unit='0.1 work-credit',metered=False,
        order='chronological',panels=panels,groups={k:dict(v) for k,v in totals.items()},retainMinusBaseline=net))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    main()
