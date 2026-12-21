"""Check joint availability using all reachable integer totals, with multiplicities.
Compute the offline certificate minimum by subset size and endpoint shifts."""
from collections import Counter
from functools import lru_cache
from audit import sign,variables,labels

def verify(job,truth,methods,traces,inv):
    original=labels()
    assert all(truth[k]==v for k,v in original.items())
    lo,hi,keys,ops,w,probs=variables(job['input'],truth)
    assert lo==hi and len(keys)==24
    labels_by_key={k:int(truth[ops[k]][1]) for k in keys}
    actual=lo+sum(w[k]*labels_by_key[k] for k in keys)
    answer=sign(actual,actual)
    # Independent subset DP over attainable bounds when only actual labels
    # on the selected subset are known. Count every subset exactly once.
    subsets=Counter({(lo,hi,0):1})
    for k in keys:
        value=w[k]*labels_by_key[k]
        next_states=Counter()
        for (l,u,n),frequency in subsets.items():
            next_states[l+value,u+value,n+1]+=frequency
            next_states[l+min(0,w[k]),u+max(0,w[k]),n]+=frequency
        subsets=next_states
    assert sum(subsets.values())==1<<len(keys)
    minimum=min(n for l,u,n in subsets if sign(l,u)==answer)
    def bucket(k,m):
        if m in ('forecast','threshold'):return w[k],probs[k]
        if m=='uniform':return w[k],512
        return (w[k],512 if m=='symmetric' else 64*max(1,min(15,(probs[k]+32)//64)))
    @lru_cache(None)
    def value(state,point):
        if not state:return 0
        if sign(point+sum(min(0,x) for x,_ in state),point+sum(max(0,x) for x,_ in state))!='inconclusive':
            return 0
        return 1024**len(state)+min(future(state,point,q) for q in set(state))
    def future(state,point,action):
        sub=list(state)
        sub.remove(action)
        sub=tuple(sub)
        delta,p=action
        return (1024-p)*value(sub,point)+p*value(sub,point+delta)
    count={}
    new={}
    rank=lambda k:(-abs(w[k]),k)
    for m in methods:
        path=traces[m]['transcript']
        opens=traces[m]['opened']
        assert len(path)==len(opens)+1 and minimum<=len(opens)<=len(keys)
        rest=list(keys)
        base=lo
        for i,status in enumerate(path):
            outcomes=Counter({base:1})
            for k in rest:
                extra={t+w[k]:n for t,n in outcomes.items()}
                outcomes.update(extra)
            assert sum(outcomes.values())==1<<len(rest)
            assert (status['lower'],status['upper'])==(min(outcomes)/10,max(outcomes)/10)
            assert status['used']==i and status['remaining']==len(rest)
            if not rest or (m!='exhaustive' and {sign(t,t) for t in outcomes}=={answer}):
                assert i==len(opens) and status['reason']==answer and status['next'] is None and status['expected'] is None
                break
            assert status['reason']=='review'
            if m=='threshold':
                assert status['expected'] is None
                if len({w[k] for k in rest})==1:
                    assert len(rest)<=14
                    state=tuple(sorted(bucket(k,m) for k in rest))
                    q=status['next']['revision']
                    assert q in rest
                    assert future(state,base,bucket(q,m))+1024**len(rest)==value(state,base)
                else:q=min(rest,key=rank)
            elif m in ('pooled','symmetric') or (m in ('forecast','uniform') and len(rest)<=14):
                state=tuple(sorted(bucket(k,m) for k in rest))
                q=min(rest,key=lambda k:(future(state,base,bucket(k,m)),rank(k)))
                bits=4 if m in ('pooled','symmetric') else 10
                numerator,rem=divmod(value(state,base),2**((10-bits)*len(rest)))
                assert rem==0
                assert status['expected']==dict(revision=q,numerator=str(numerator),exponent=bits*len(rest))
            else:
                q=min(rest,key=rank) if m in ('width','forecast','uniform') else rest[0]
                assert status['expected'] is None
            assert status['next']==dict(revision=q,operation=ops[q])
            assert opens[i]==dict(operation=ops[q],bytes=1024)
            base+=w[q]*labels_by_key[q]
            rest.remove(q)
        else:raise AssertionError('incomplete joint decision')
        count[m]=len(opens)
        new[m]=sum(x['operation'] in inv['entries'] for x in opens)
    return dict(verdict=answer,reads=count,fresh=new,minimum=minimum,completions=1<<len(keys),
                fullBounds=[actual/10,actual/10])
