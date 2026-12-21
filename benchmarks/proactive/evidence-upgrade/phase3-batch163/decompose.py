"""Post-registration sensitivity analysis. Never inputs to the registered gates."""
from math import fsum
from collections import defaultdict
from score_native import read,trace,emit,HI,LO,GRID

def reward(a,bits,u):
    f=a%2
    picked=f^int(u>=(LO if a>=2 and not bits[f] else HI))
    return 105*int(bits[picked])-22-4*int(a>=2)


def audit():
    data=read('native')
    inputs=read('inputs')
    groups=inputs['eligible']
    assert len(groups)>0
    per={str(g):defaultdict(float) for g in groups}
    distribution={0:1.}
    examples=[]
    rows=[]
    for panel,results in enumerate(data['decisions']):
        cases=inputs['cases'][panel::4]
        days=trace(panel,'behavior')['days'][48:]
        for i,day in enumerate(days):
            import json
            plan=json.loads(day['admission'])['plan']
            b=plan['menu']
            d=b['table'][b['direct']]['actions']
            observations=[([x<=1000 for x in c['values'][48+i]],c['draws'][48+i][1]) for c in cases]
            def value(actions):
                return sum(reward(a,bits,u) for a,(bits,u) in zip(actions,observations,strict=True))
            reference=value(d)
            for name in results:
                assert abs(results[name][i]['reward']-value(results[name][i]['actions'])/10)<1e-9
            support=[(b['table'][j]['actions'],p) for j,p in enumerate(b['envelope']['probabilities']) if p]
            pmf=defaultdict(float)
            for a,p in support:
                pmf[value(a)-reference]+=p
            alternative=defaultdict(float)
            for delta,p in pmf.items():
                for net,prob in distribution.items():alternative[net+delta]+=p*prob
            distribution=alternative
            for j,(bits,u) in enumerate(observations):
                group=per[str(groups[j])]
                def gain(a,draw=u):
                    return (reward(a,bits,draw)-reward(d[j],bits,draw))/10
                def average(a):
                    return (LO*gain(a,0)+(HI-LO)*gain(a,LO)+(GRID-HI)*gain(a,HI))/GRID
                group['realized']+=gain(results['minimax'][i]['actions'][j])
                group['paired']+=gain(results['paired'][i]['actions'][j])
                group['menuExpected']+=fsum(p*gain(a[j]) for a,p in support)
                group['bothExpected']+=fsum(p*average(a[j]) for a,p in support)
                group['pairedExpected']+=average(results['paired'][i]['actions'][j])
                group['midpointExpected']+=average(results['average'][i]['actions'][j])
                group['pureExpected']+=average(results['pure'][i]['actions'][j])
                group['readBenefit']+=fsum(p*(average(a[j])-average(a[j]%2)) for a,p in support)
                group['staticExpected']+=average(results['static'][i]['actions'][j])
                group['changes']+=int(any(a[j]!=d[j] for a,p in support))
            picked=results['minimax'][i]['actions']
            delta=(value(picked)-reference)/10
            if delta:
                examples.append(dict(panel=panel,date=inputs['dates'][16+i],change=delta,direct=d,chosen=picked,
                    changes=[dict(source=groups[j],valid=bits,draw=u) for j,(bits,u) in enumerate(observations)
                             if picked[j]!=d[j]]))
            rows.append((panel,i,delta))
    totals={name:fsum(x[name] for x in per.values()) for name in next(iter(per.values()))}
    assert abs(fsum(distribution.values())-1)<1e-10
    assert abs(fsum(x*p for x,p in distribution.items())/10-totals['menuExpected'])<1e-9
    report=read('review')
    assert abs(report['archiveExpectedDelta']-totals['menuExpected'])<1e-9
    assert abs(report['differences']['direct']['logical']-totals['realized'])<1e-9
    assert abs(totals['paired']-(data['pooled']['paired']['logical']-data['pooled']['direct']['logical']))<1e-8
    pnl=dict(win=fsum(p for x,p in distribution.items() if x>0),
             tie=distribution.get(0,0.),loss=fsum(p for x,p in distribution.items() if x<0))
    result=dict(posthoc=True,bySource={k:dict(v) for k,v in per.items()},totals=totals,
        realizedDays=dict(gain=sum(x>0 for _,_,x in rows),loss=sum(x<0 for _,_,x in rows)),
        exampleLoss=next((x for x in examples if x['change']<0),None),
        exampleGain=next((x for x in examples if x['change']>0),None),
        conditionalProbability=pnl)
    print(totals,pnl)
    emit('decomposition',result)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    audit()
