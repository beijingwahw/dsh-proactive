"""Post hoc mechanism diagnosis. Counterfactual replay only, no policy selection.
Keep B158 direct histories, first roles, native draws and collection slots fixed.
Cross all source rotations/permutations with hiding the redirect label.
"""
from itertools import permutations
from statistics import mean
from grade import read,base,emit,HI,LO,GRID

def observation(s,disclose):
    if disclose and s['disclosed'] is not None:
        assert not s['hit']
        return 1+s['role'] if s['disclosed'] else 0
    return 4+2*s['role']+int(s['hit'])

def calculate():
    data=read('inputs')
    n=len(data['eligible'])
    assert n==4
    sources=[read('protocol')['sources'][i]['repo'] for i in data['eligible']]
    paths=list(permutations(range(n)))
    counts={(p,disclose):[0]*n for p in paths for disclose in (False,True)}
    credits={k:0 for k in counts}
    reads={k:0 for k in counts}
    observed=read('logs')
    warmup=read('warmup')
    frequencies={name:[0]*n for name in ('mix','mask','retain','shuffle')}
    rescues={name:[0]*n for name in frequencies}
    firstLoss=None
    for panel in range(4):
        cases=data['cases'][panel::4]
        # The early and late histories are the same for all four experts.
        # A recipient j can be given each of four collection histories.
        pairs=[(j,k,paid) for j in range(n) for k in range(n) for paid in (False,True)]
        weights={pair:[1/len(base.cells)]*len(base.cells) for pair in pairs}
        for i in range(96):
            if i<48:
                row=warmup[panel][i]
                order=row['orders'] if i<32 else [None]*n
                if i>=32:
                    q=[base.forecast(base.cells,weights[j,j,False]) for j in range(n)]
                    order=[int(v[1]>v[2]+1e-12) for v in q]
            else:
                row=observed[panel*48+i-48]
                p=row['plan']
                order=[q['first'] for q in p['reference']]
                actual=[]
                for j,case in enumerate(cases):
                    values=case['values'][i]
                    draw=case['draws'][i][1]
                    actual.append(int(LO<=draw<HI and values[order[j]]>1000 and values[1-order[j]]<=1000))
                rates={(j,k,d):10.5*(HI-LO)/GRID*base.forecast(base.cells,v)[1+order[j]]-.4
                       for (j,k,d),v in weights.items()}
                def pick(perm,pay):
                    q=[rates[j,k,pay] for j,k in enumerate(perm)]
                    if max(q)<=1e-10:return None
                    return next(j for j in [(t+i-32)%n for t in range(n)] if q[j]>=max(q)-1e-10)
                for key in counts:
                    choice=pick(*key)
                    if choice is None:continue
                    counts[key][choice]+=actual[choice]
                    reads[key]+=1
                    credits[key]+=105*actual[choice]-4
                identity=tuple(range(n))
                assert pick(identity,False)==p['mask'] and pick(identity,True)==p['retain']
                models=dict(mask=p['mask'],retain=p['retain'],mix=p['proposal'],shuffle=pick((1,2,3,0),True))
                for name,j in models.items():
                    if j is None:continue
                    frequencies[name][j]+=1
                    rescues[name][j]+=actual[j]
                x,y=p['proposal'],p['mask']
                if firstLoss is None and x is not None and y is not None and actual[x]<actual[y]:
                    firstLoss=dict(panel=panel,index=i,date=data['dates'][i-32],
                        alternatives=[dict(stream=j,first=order[j],values=cases[j]['values'][i],
                                  rescue=actual[j],mix=p['mixture'][j]['net'],direct=p['reference'][j]['net'],
                                  retained=p['quotes'][j]['net'],weight=p['weights'][j][0]) for j in [x,y]])
            samples=[]
            for j,f in enumerate(row['facts']):
                role=order[j]^int(f['draw']>=HI)
                moved=f['chosen']!=role
                if moved:assert f['inspected'] is False
                samples.append(dict(role=role,hit=not moved and f['hit'],disclosed=f['hit'] if moved else None))
            for j,k,paid in pairs:
                s=observation(samples[k if 32<=i<48 else j],paid and 32<=i<48)
                weights[j,k,paid]=base.update(base.cells,weights[j,k,paid],s)
    pooled=read('scores')['pooled']
    for name in frequencies:
        assert sum(frequencies[name])==pooled[name]['testReads']
        assert sum(rescues[name])==pooled[name]['rescues']
    out=[]
    for p in paths:
        row=dict(permutation=list(p),paired=sum(counts[p,True]),direct=sum(counts[p,False]),
                 incremental=(credits[p,True]-credits[p,False])/10)
        out.append(row)
    for key,name in [(((0,1,2,3),True),'retain'),(((0,1,2,3),False),'mask'),(((1,2,3,0),True),'shuffle')]:
        assert counts[key]==rescues[name] and reads[key]==pooled[name]['testReads']
    return dict(exploratory=True,sources=sources,reads=frequencies,rescues=rescues,
                firstLoss=firstLoss,permutations=out,
                pairedBetter=sum(x['incremental']>0 for x in out),pairedWorse=sum(x['incremental']<0 for x in out),
                meanIncremental=round(mean(x['incremental'] for x in out),6))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    out=calculate()
    print({k:v for k,v in out.items() if k!='permutations'})
    emit('diagnosis',out)
