"""Support for one deterministic choice at the training boundary.
When both stop, the subsequent frozen decision rule is identical. Otherwise
free is unsupported. Never use the unexecuted file as an IPS observation.
"""
import sys,json
from math import fsum
from model import HERE,check,load
from score import loadtrace

def grade():
    data,_,digest=load()
    scored=json.loads((HERE/'scores.json').read_bytes())
    assert scored['inputs']==digest
    rows=[]
    for c,r in zip(data['cases'],scored['series'],strict=True):
        assert c['key']==r['key']
        t=loadtrace(c['key'])
        review=t['review']
        a=json.loads((review['rounds'][0] if review['rounds'] else review)['receipt'])
        law=a['probabilities']
        assert set(law)=={'stop',*(str(q['index']) for q in a['candidates'])}
        choice='stop' if a['selected'] is None else str(a['selected'])
        assert all(type(v)==int and v in (0,1) for v in law.values())
        assert sum(law.values())==law[choice]==1
        cost=.4*len(review['rounds'])
        observed=r['scores']['review']['net']
        assert -2.2*64-cost-1e-9<=observed<=8.3*64-cost+1e-9
        context=[]
        for w in t['windows'][:32]:
            row=w['saved']['records'][0]
            context.append([row['decision']['id'],row['decision']['chosenModel'],row['verdict']['goalAchieved']])
        # Difference is always review minus free, conditional on the logged
        # training path. Both choose stop => identical trajectories.
        interval=[0.,0.] if law['stop'] else [observed-8.3*64,observed+2.2*64]
        rows.append(dict(key=c['key'],context=context,behavior=law,chosen=choice,target={'stop':1},
            weight=law['stop'],observed=observed,bounds=interval))
    weights=[r['weight'] for r in rows]
    s=sum(weights)
    q=sum(x*x for x in weights)
    gap=len(rows)-s
    return dict(inputs=digest,contrast='review minus free, same training path, deployment net',
        unsupported=gap,n=len(rows),weightSum=s,sumSquares=q,maxWeight=max(weights),ess=s*s/q if q else 0,
        ipsDifference=None if gap else 0.,reason='uncovered stop' if gap else 'identical policy on recorded paths',
        bounds=[fsum(r['bounds'][k] for r in rows)/len(rows) for k in (0,1)],rows=rows)

if __name__=='__main__':
    result=grade()
    print({k:v for k,v in result.items() if k!='rows'})
    dest=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(dest.read_bytes()),result)
