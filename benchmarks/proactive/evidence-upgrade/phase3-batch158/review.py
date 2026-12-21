"""Score the behavior log before consulting any alternate run."""
from math import log,sqrt,fsum
from itertools import product
from grade import HI,LO,read,check,emit,trace
import json

def errors():
    for x,y in product((None,0,1),repeat=2):
        law=[]
        for a in (0,1):
            def half(z,observed):
                return 0 if z is None else 1+2*observed*(2*z-1)
            law.append(half(x,a)-half(y,1-a)-2*((x or 0)-(y or 0)))
        assert sum(law)==0 and law[0]**2<=(int(x is not None)+int(y is not None))**2
    # Enumerate the crossing probability exactly for 48 double-eligible steps
    # under the worst sign variance. A pointwise 1.96-sigma rule fails this.
    def crossing(width):
        paths={0:1}
        for i in range(1,49):
            following={}
            for t,count in paths.items():
                for u in (t-2,t+2):
                    if abs(u)<=width(4*i):following[u]=following.get(u,0)+count
            paths=following
        return 1-sum(paths.values())/2**48
    bound=lambda v:sqrt((48+v)*log((48+v)/(48*.05**2)))
    assert crossing(bound)<.05<crossing(lambda v:1.96*sqrt(v))
    return [crossing(bound),crossing(lambda v:1.96*sqrt(v))]

def confidence():
    output=read('estimate')
    rows=read('logs')
    assert len(rows)==len(output['sequence'])==192
    weights={'proposal':[],'mask':[]}
    pay=[]
    half=low=high=fees=one=two=count=0
    for i,(row,entry) in enumerate(zip(rows,output['sequence'],strict=True)):
        p=row['plan']
        assert (row['panel'],row['index'])==(i//48,48+i%48)
        chosen=p['selected']
        diff=p['proposal']!=p['mask']
        count+=diff
        def arm(j):return 0 if j is None else j+1
        can=set()
        for j,f in enumerate(row['facts']):
            k=p['reference'][j]['first']
            if LO<=f['draw']<HI and (k!=f['chosen'] or not f['hit']):can.add(j)
        hit=int(chosen in can and row['facts'][chosen]['hit'])
        pay.append(105*hit-4*int(chosen is not None))
        n=sum(p[t] in can for t in weights) if diff else 0
        one+=int(n==1)
        two+=int(n==2)
        for name,sign in (('proposal',1),('mask',-1)):
            j=p[name]
            mu=p['probabilities'][arm(j)]
            assert mu==(.5 if diff else 1)
            w=int(j==chosen)/mu
            weights[name].append(w)
            fees+=sign*4*int(j is not None)
            if j not in can:continue
            half+=sign*(1+w*(2*hit-1))
            if j==chosen:
                low+=sign*hit
                high+=sign*hit
            elif sign==1:high+=1
            else:low-=1
        variance=one+4*two
        radius=5.25*sqrt((variance+48)*log((variance+48)/(48*.05**2)))
        estimate=5.25*half-fees/10
        bounds=[(105*z-fees)/10 for z in (low,high)]
        interval=[max(bounds[0],estimate-radius),min(bounds[1],estimate+radius)]
        check(entry,dict(key=row['key'],variance=variance,feasible=bounds,lower=interval[0],upper=interval[1]))
    valid=interval[0]<=interval[1]
    for t,w in weights.items():
        total=sum(w)
        ess=total**2/sum(x*x for x in w) if total else 0.
        valid=valid and ess>=64 and max(w)<=2
        ips=fsum(x*y for x,y in zip(w,pay))/10
        check(output['mix' if t=='proposal' else t],
              dict(weight=total,ess=ess,maximum=max(w),ips=ips if ess>=64 else None))
    assert (one,two,count)==(output['single'],output['double'],output['disagreements'])
    check(output['interval'],interval if valid else None)
    check(output['estimate'],estimate if valid else None)
    check(output['feasible'],bounds)
    assert output['verdict']==('unidentified' if not valid else 'positive' if interval[0]>0 else
                                'negative' if interval[1]<0 else 'inconclusive')
    return output,valid

def calculate():
    output,valid=confidence()
    s=read('scores')
    pooled=s['pooled']
    contrasts={m:{x:round(pooled['mix'][x]-v[x],8) for x in ('hits','last','logical','late','net','rescueBrier','jointBrier')}
               for m,v in pooled.items() if m not in ('mix','mix-random')}
    cases=[]
    paired=0
    decisions={m:0 for m in ('mask','retain','mix-fixed','mix-shuffle')}
    for k in range(4):
        runs={m:trace(k,m)['days'] for m in ['mix','mix-random',*decisions]}
        for i in range(96):
            plans={m:json.loads(run[i]['admission'])['plan'] for m,run in runs.items()}
            p=plans['mix']
            for field in ('mixture','weights','proposal','quotes','reference'):
                assert p[field]==plans['mix-random'][field]
            assert p['quotes']==plans['retain']['quotes']==plans['mask']['quotes']==plans['mix-fixed']['quotes']
            assert p['reference']==plans['mask']['reference']
            if i<48:continue
            for m in decisions:decisions[m]+=p['selected']!=plans[m]['selected']
            def rescue(m):return sum(x['disclosed'] is True for x in runs[m][i]['state']['samples'])
            delta=rescue('mix')-rescue('mask')
            paired+=105*delta-4*(int(p['proposal'] is not None)-int(p['mask'] is not None))
            lo,hi=output['sequence'][48*k+i-48]['feasible']
            assert lo-1e-8<=paired/10<=hi+1e-8
            if delta:cases.append(dict(panel=k,index=i,delta=delta,mix=p['proposal'],mask=p['mask']))
    linked=read('linked')
    assert paired/10==contrasts['mask']['logical']
    assert decisions['mask']==output['disagreements']
    check(output['feasible'],linked['isolated']['range'])
    for v in linked.values():assert v['range'][0]<=paired/10<=v['range'][1]
    gates=dict(supported=valid,positiveLower=output['verdict']=='positive',
               sources=len(s['overlap'])>=5,late=contrasts['mask']['late']>0)
    for m,v in contrasts.items():
        for x in ['logical','net']:gates[m+'.'+x]=v[x]>0
    result=dict(deploy=False,passed=all(gates.values()),gates=gates,contrasts=contrasts,
        paired=paired/10,estimate=output['estimate'],interval=output['interval'],linked=linked['all']['range'],
        decisions=decisions,wins=sum(x['delta']>0 for x in cases),losses=sum(x['delta']<0 for x in cases),
        cases=cases,syntheticCrossings=errors())
    print({k:v for k,v in result.items() if k not in ('cases','gates','contrasts')})
    print('Failed',[k for k in gates if not gates[k]])
    return result

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    emit('results',calculate())
