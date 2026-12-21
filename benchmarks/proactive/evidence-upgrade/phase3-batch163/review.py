"""Independently integrate all feasible labels and check design-based inference."""
from itertools import product
from math import fsum,log,sqrt
from score_native import read,trace,check,emit,HI,LO,base

def infer(row,facts):
    plan=row['plan']
    b=plan['menu']
    pick=plan['lottery']['choice']
    pi=b['envelope']['probabilities']
    mu=plan['lottery']['probabilities']
    d=b['direct']
    assert all(v==(p+(a==d))/2 for a,(v,p) in enumerate(zip(mu,pi,strict=True)))
    S=[a for a,x in enumerate(mu) if x]
    diff={a:pi[a]-(a==d) for a in S}
    actions={a:b['table'][a]['actions'] for a in S}
    price=-.4*fsum(diff[a] for a in S if max(actions[a])>=2)
    def outcomes(a,j,z):
        first=actions[a][j]%2
        cut=LO if actions[a][j]>=2 and not base.bit(z,first) else HI
        return base.bit(z,first^int(facts[j]['draw']>=cut))
    coeff={}
    for a in S:
        coeff[a]=[]
        for j in range(len(facts)):
            equiv=[k for k in S if all(outcomes(a,j,z)==outcomes(k,j,z) for z in range(4))]
            coeff[a].append(10.5*fsum(diff[k] for k in equiv)/fsum(mu[k] for k in equiv))
    def statistic(a,hits):
        return price+fsum(x*(y-.5) for x,y in zip(coeff[a],hits,strict=True))
    estimate=statistic(pick,[f['hit'] for f in facts])
    possible=[]
    span=0.
    for world in product(range(4),repeat=len(facts)):
        pay={a:[outcomes(a,j,z) for j,z in enumerate(world)] for a in S}
        values={a:statistic(a,pay[a]) for a in S}
        expected=price+10.5*fsum(diff[a]*sum(pay[a]) for a in S)
        assert abs(expected-fsum(mu[a]*values[a] for a in S))<1e-10
        span=max(span,max(values.values())-min(values.values()))
        if all(base.bit(z,f['chosen'])==f['hit'] and
               (f['inspected'] is None or base.bit(z,actions[pick][j]%2)==f['inspected'])
               for j,(z,f) in enumerate(zip(world,facts,strict=True))):
            assert abs(values[pick]-estimate)<1e-10
            possible.append(expected)
    stats=dict(key=row['key'],choice=pick,span=span,estimate=estimate,lower=min(possible),upper=max(possible),
        reward=(105*sum(f['hit'] for f in facts)-22*len(facts)-4*int(max(actions[pick])>=2))/10)
    return stats,pi[pick]/mu[pick],int(pick==d)/mu[pick]


def audit():
    rows=[]
    weights={'pi':[],'base':[]}
    for k in range(4):
        for day in trace(k,'behavior')['days'][48:]:
            import json
            row,p,d=infer(json.loads(day['admission']),[w['fact'] for w in day['windows']])
            rows.append(row)
            weights['pi'].append(p)
            weights['base'].append(d)
    assert len(rows)==192 and len({r['key'] for r in rows})==192
    diagnostics={}
    for name,w in weights.items():
        ess=fsum(w)**2/(fsum(x*x for x in w) or 1)
        diagnostics[name]=dict(ess=ess,maximum=max(w),weight=fsum(w))
        if ess<64 or max(w)>2:
            return dict(identified=False,reason='insufficient overlap',diagnostics=diagnostics)
    total=lambda key:fsum(r[key] for r in rows)
    estimate=total('estimate')
    radius=sqrt(log(40)/2*fsum(x['span']**2 for x in rows))
    feasible=[total('lower'),total('upper')]
    interval=[max(feasible[0],estimate-radius),min(feasible[1],estimate+radius)]
    if interval[0]>interval[1]+1e-9:
        return dict(identified=False,reason='empty intersection',diagnostics=diagnostics)
    return dict(identified=True,diagnostics=diagnostics,estimate=estimate,radius=radius,
        feasible=feasible,interval=interval,rows=rows)


def review():
    result=audit()
    check(read('contrast'),result)
    data=read('native')
    panels=data['decisions']
    totals=data['pooled']
    decisions=[x for panel in panels for x in panel['minimax']]
    oracle=fsum(r['minimax'] for r in decisions)-totals['direct']['logical']
    if result['identified']:
        for r,x,p in zip(result['rows'],decisions,[x for panel in panels for x in panel['direct']],strict=True):
            assert r['lower']-1e-9<=x['minimax']-p['reward']<=r['upper']+1e-9
        assert result['feasible'][0]-1e-9<=oracle<=result['feasible'][1]+1e-9
    summary={k:v for k,v in result.items() if k!='rows'}
    forecasts={law:{m:fsum(d['forecast'][law][m] for d in decisions) for m in ('paired','minimax')}
        for law in ('direct','paired')}
    stats=dict(different=sum(r['paired']!=r['direct'] for r in decisions),
        mixed=sum(r['mixed'] for r in decisions),third=sum(r['third'] for r in decisions),
        outside=sum(r['nonEndpoint'] for r in decisions),changed=sum(r['actions']!=r['direct'] for r in decisions),
        pureLoss=fsum(r['pureLoss'] for r in decisions),nominal=fsum(r['nominal'] for r in decisions))
    diffs={m:{key:round(totals['minimax'][key]-v[key],8) for key in
              ['logical','net','late','hits','base','rescues','jointBrier','rescueBrier']}
           for m,v in totals.items() if m!='minimax'}
    gains=[round(panel['minimax']['logical']-panel['direct']['logical'],8) for panel in data['panels']]
    gates=dict(five=len(data['overlap'])==5,expected=oracle>1e-9,
               lower=result['identified'] and result['interval'][0]>1e-9)
    for m,d in diffs.items():
        if m!='behavior':
            for k in ('logical','net','late'):gates[m+'.'+k]=d[k]>0
    report=dict(againstDirect=summary,archiveExpectedDelta=oracle,
        panelGains=gains,forecastDelta=forecasts,decisions=stats,differences=diffs,gates=gates,
        passed=all(gates.values()),deploy=False)
    print(summary,oracle)
    print(stats,forecasts,gains)
    print('Gate failures',[k for k,v in gates.items() if not v])
    emit('review',report)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    review()
