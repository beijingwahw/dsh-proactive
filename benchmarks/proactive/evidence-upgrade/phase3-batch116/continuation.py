"""Post hoc measurement of horizon truncation on the public projections.
Neither arm may pay again after the considered window. The observer of
the extra label supplies the predictive law for BOTH continuations.
"""
from functools import lru_cache
import json
import sys
from verify import HERE,load_cases,check
from temporal import model,best,law,describe,plan


@lru_cache(120000)
def evolve(hist,t):
    return tuple(model(events,t,'safe')['forecast'] for events in hist)


def append(hist,t,j,y):
    return tuple(events+((t,y),) if i==j else events for i,events in enumerate(hist))


@lru_cache(80000)
def tail(full,visible,t,h):
    # Conditional expected hits at each future offset. Only the selected
    # outcome is needed. The hidden label remains hidden on the blind arm.
    if not h:return ()
    truth=evolve(full,t)
    weights=law(best(evolve(visible,t)))
    ans=[sum(a*b for a,b in zip(weights,truth))]+[0.]*(h-1)
    if h>1:
        for j,weight in enumerate(weights):
            for bit in (0,1):
                w=weight*(truth[j] if bit else 1-truth[j])
                after=append(full,t,j,bit)
                seen=after if full==visible else append(visible,t,j,bit)
                for i,x in enumerate(tail(after,seen,t+1,h-1)):
                    ans[i+1]+=w*x
    return tuple(ans)


def quote(hist,t,h):
    x,y=evolve(hist,t)
    prob=law(best([x,y]))
    out=[]
    for j in (0,1):
        gains=[]
        for k in range(4):
            bits=divmod(k,2)
            hidden=append(hist,t,1-j,bits[1-j])
            full=append(hidden,t,j,bits[j])
            informed=tail(full,full,t+1,h)
            baseline=tail(full,hidden,t+1,h)
            gains.append([10.5*prob[1-j]*(a-b) for a,b in zip(informed,baseline)])
        nets=[]
        for c in (max(0,x+y-1),min(x,y),x*y):
            v=-.4
            values=[]
            for i in range(h):
                v+=sum(w*g[i] for w,g in zip([1-x-y+c,y-c,x-c,c],gains))
                values.append(v)
            nets.append(values)
        out.append(nets)
    return out


def run(case,score,observed):
    import gzip
    with gzip.open(HERE/'traces'/(case['key']+'-passive.json.gz')) as f:
        tape=json.load(f)['state']['records']
    hist=((),())
    table=[]
    width=5
    for t in range(23):
        row=tape[t]
        if t>=8:
            h=min(width,23-t)
            desc,p=describe(hist,t,'safe',[])
            check(row['priorDecision']['predictions'],dict(zip(['s0','s1'],p)))
            prices=quote(hist,t,h)
            _,ref,_,_=plan(hist,t,'safe',24-t,p)
            check([[seq[0] for seq in v] for v in prices],ref['netByScope'])
            table.append(prices)
        j=int(row['decision']['chosenModel'][1])
        bit=int(0<=case['values'][t][j]<=1000)
        assert bit==row['verdict']['goalAchieved']
        hist=append(hist,t,j,bit)
    decisions=[]
    for h in range(1,width+1):
        events=[]
        for i,values in enumerate(table):
            depth=min(h,15-i)-1
            lower=[min(a[depth],b[depth]) for a,b,_ in values]
            j=best(lower)
            if lower[j]>1e-12:
                # Lookup uses held-out truth only after fixing action and time.
                q=observed['interventions'][i*2+j]
                assert (q['at'],q['scope'])==(i,j)
                events.append(dict(at=i,scope=j,lower=lower[j],hits=q['totalLift'],net=q['net'],
                                   increment=[v[depth] for v in values[j]]))
        decisions.append(events[0] if events else None)
    assert decisions[0] is None and not score['arms']['safe']['queries']
    tail.cache_clear()
    evolve.cache_clear()
    return dict(key=case['key'],cohort=case['cohort'],block=case['block'],prices=table,firstPositive=decisions)


def evaluate():
    _,cases,_=load_cases()
    scores=json.loads((HERE/'scores.json').read_bytes())
    obs=json.loads((HERE/'opportunities.json').read_bytes())
    rows=[]
    for c,s,o in zip(cases,scores['paths'],obs['paths'],strict=True):
        assert c['key']==s['key']==o['key']
        if c['cohort'].startswith('timeout-'):
            rows.append(run(c,s,o))
    groups={}
    for name in sorted({r['cohort'] for r in rows}):
        batch=[r for r in rows if r['cohort']==name]
        assert len(batch)==9
        stats=[]
        for i in range(5):
            events=[r['firstPositive'][i] for r in batch if r['firstPositive'][i]]
            stats.append(dict(successors=i+1,reads=len(events),hits=sum(z['hits'] for z in events),
                               net=sum(z['net'] for z in events),
                               largest=max(min(a[min(i,len(a)-1)],b[min(i,len(b)-1)])
                                    for r in batch for q in r['prices'] for a,b,_ in q)))
        groups[name]=stats
    return dict(classification='post hoc first positive robust quote vs no purchase. All 5 horizons, fixed files and draws, no hardware, no timing optimum',cohorts=groups,paths=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    data=evaluate()
    out=HERE/'continuation.json'
    if sys.argv[1:]==['--record']:
        with out.open('x') as f:json.dump(data,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[1:] and json.loads(out.read_bytes())==data
    print(data['cohorts'])
