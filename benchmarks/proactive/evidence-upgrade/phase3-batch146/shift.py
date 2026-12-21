"""Post-hoc reversal diagnostic on the fixed training and deployment files.
Only the evaluator sees both labels. Never use this to select a policy.
"""
import json,sys
from math import fsum
from model import load,H,HERE,posterior,check,old
from score import mean,score

def grade():
    data,_,digest=load()
    recorded=json.loads((HERE/'scores.json').read_bytes())
    assert recorded['inputs']==digest
    groups={}
    for c,r in zip(data['cases'],recorded['series'],strict=True):
        assert c['key']==r['key']
        s=r['scores']
        base=s['free']['initial']
        chosen=s['review']['initial']
        cost=.4*s['review']['reads']
        y=[[int(0<=v<=1000) for v in pair] for pair in c['values']]
        facts=[]
        for i,pair in enumerate(y[:32]):
            k=c['swaps'][i]^int(c['draws'][i][1]>=old.HI)
            facts.append((k,bool(pair[k])))
        mass=posterior(facts,{})[1]
        check(score(c,mass,0),s['free'])
        online=score(c,mass,0,True)
        # Repeat the 32 training dates twice to match the deployment length.
        # Compare the two already-locked ranks, with identical exposure.
        def gain(rows):
            return 10.5*(2*H-1)*sum(x[chosen]-x[base] for x in rows)
        before=2*gain(y[:32])
        after=gain(y[32:])
        check(after-cost,s['review']['integrated']-s['free']['integrated'])
        # Deliberately infeasible measurement, 32 uncharged extra labels.
        # It is neither an eligible strategy nor a performance upper bound.
        complete=posterior(facts,{i:bool(pair[1-facts[i][0]]) for i,pair in enumerate(y[:32])})[1]
        full=score(c,complete,0)
        row=dict(key=c['key'],trainingContrast=before,shift=after-before,cost=cost,
            realizedContrast=after-cost,unlimitedMinusFree=full['integrated']-s['free']['integrated'],
            onlineFree=online['net'],onlinePaid=s['online']['net'],onlinePaidMinusFree=s['online']['net']-online['net'])
        groups.setdefault(str(r['source']),[]).append(row)
    def combine(v):
        return {k:mean(r[k] for r in v) for k in v[0] if k!='key'}
    sources={k:combine(v) for k,v in groups.items()}
    pooled=combine(list(sources.values()))
    check(pooled['trainingContrast']+pooled['shift']-pooled['cost'],pooled['realizedContrast'])
    return dict(kind='post-hoc, fixed exogenous outcomes, privileged diagnostic only',promotion=False,
        pooled=pooled,sources=sources,rows=groups)

if __name__=='__main__':
    result=grade()
    print(result['pooled'])
    dest=HERE/'shift.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x',newline='\n') as f:json.dump(result,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(dest.read_bytes()),result)
