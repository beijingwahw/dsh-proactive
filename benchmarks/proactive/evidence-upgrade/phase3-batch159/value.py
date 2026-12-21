"""Separate the observed one-window information effect from immediate rescue.
Score after the experiment with the fixed, independent task outcomes. No
counterfactual files are sent to the experimental planner or OPE routine."""
from grade import base,read,emit,LO,HI
from math import fsum

def allocation(states,i):
    q=[base.forecast(base.cells,s['direct']) for s in states]
    first=[int(v[1]>v[2]+1e-12) for v in q]
    rates=[base.net(base.forecast(base.cells,s['allocation']),x) for s,x in zip(states,first)]
    order=[(i-32+t)%len(q) for t in range(len(q))]
    j=next((k for k in order if rates[k]>=max(rates)-1e-10 and rates[k]>0),None) if max(rates)>1e-10 else None
    return j,first

def score():
    cases=read('inputs')['cases']
    logs=read('warmup')
    label_flips=0
    records=[]
    for panel,days in enumerate(logs):
        source=cases[panel::4]
        n=len(source)
        states=base.start(n)
        strata={True:[],False:[]}
        for i,day in enumerate(days):
            p=day['plan']
            samples=[]
            for j,f in enumerate(day['facts']):
                first=p['reference'][j]['first']
                x=first^int(f['draw']>=HI)
                hit=f['hit'] if x==f['chosen'] else f['inspected']
                extra=None
                if f['chosen']!=first and f['inspected'] is not None:
                    extra=f['hit'] if x!=f['chosen'] else f['inspected']
                    strata[hit].append(extra)
                samples.append(dict(role=x,hit=hit,disclosed=extra))
            blind=base.advance(states,'myopic',i,[dict(x,disclosed=None) for x in samples])
            states=base.advance(states,'myopic',i,samples)
            if i<32:continue
            chosen=p['selected']
            def winner(name):
                order=[(i-32+k)%n for k in range(n)]
                xs=[q[name] for q in p['design']]
                return next(k for k in order if xs[k]>=max(xs)-1e-10)
            full,first=allocation(states,i+1)
            hidden,other=allocation(blind,i+1)
            assert first==other
            def reward(j):
                if j is None:return 0
                observed=source[j]['values'][i+1]
                draw=source[j]['draws'][i+1][1]
                return 105*int(observed[first[j]]>1000 and observed[1-first[j]]<=1000 and LO<=draw<HI)-4
            scores=p['design'][chosen]
            assert p['greedy']==winner('moving')
            f=day['facts'][chosen]
            gain=int(f['hit'])-int(samples[chosen]['hit'])
            records.append(dict(panel=panel,index=i,chosen=chosen,greedy=p['greedy'],fixed=winner('fixed'),now=winner('now'),
                predicted=scores['moving'],predictedDisclosure=scores['disclosure'],paid=f['inspected'] is not None,
                disclosure=samples[chosen]['disclosed'] is not None,upper=f['draw']>=HI,
                immediate=(105*gain-4)/10,reference=hidden,informed=full,oneStep=(reward(full)-reward(hidden))/10,
                supported=min(p['probabilities'][1:]),probability=p['probabilities'][chosen+1]))
            assert min(p['probabilities'][1:])>0 and p['probabilities'][0]==0
        for labels in strata.values():
            label_flips+=sum(x!=y for x,y in zip(labels,labels[1:]+labels[:1]))
    metrics=read('scores')['pooled']['design']
    assert len(records)==64 and all(x['paid'] for x in records)
    assert sum(x['disclosure'] for x in records)==metrics['collectLabels']
    assert sum(x['upper'] for x in records)==metrics['upperLabels']
    assert abs(fsum(x['immediate'] for x in records)-(10.5*metrics['collectRescues']-64*.4))<1e-10
    diagnosis=dict(disclosed=sum(x['disclosure'] for x in records),permutedBits=label_flips,
        upper=sum(x['upper'] for x in records),predictedLabels=fsum(x['predictedDisclosure'] for x in records),
        fixedDisagrees=sum(x['greedy']!=x['fixed'] for x in records),myopicDisagrees=sum(x['greedy']!=x['now'] for x in records),
        otherSelected=sum(x['greedy']!=x['chosen'] for x in records),
        support=min(x['supported'] for x in records),immediate=fsum(x['immediate'] for x in records),
        predicted=fsum(x['predicted'] for x in records),oneStep=fsum(x['oneStep'] for x in records),
        changed=sum(x['reference']!=x['informed'] for x in records),
        wins=sum(x['oneStep']>0 for x in records),losses=sum(x['oneStep']<0 for x in records))
    print(diagnosis)
    return dict(summary=diagnosis,records=records)

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    emit('value',score())
