"""Verify native evidence first. Evaluate the locked controls on the same
exogenous file revisions with the same 48-bit draws. No off-policy estimate.
"""
import sys,json,gzip
from math import fsum,log,isfinite
from hashlib import shake_256
from model import HERE,old,H,load,check,plan,posterior,decision,disclose,W,likelihood

def loadtrace(key):
    with gzip.open(HERE/'traces'/(key+'.json.gz')) as f:return json.load(f)

def validate(t,c,digest,seen):
    assert t['protocol']==old.sha((HERE/'protocol.json').read_bytes()) and t['inputs']==digest
    assert t['key']==c['key'] and t['node'].startswith(('v22.','v24.'))
    assert len(t['windows'])==96
    series=t['cfg']['series']
    assert series and series not in seen
    seen.add(series)
    check(t['cfg'],dict(tenantId='paired',series=series,firstAt=10000,rule='paired-review.v1',scopes=old.S))
    facts,ids,labels,rounds=[],[],{},[]
    meter=dict(user=0,system=0,wall=0.)
    costs,hits=[],[]
    for i,w in enumerate(t['windows']):
        if i==32:
            for r in t['review']['rounds']:
                saved=json.loads(r['receipt'])
                check(saved,plan(facts,ids,labels))
                idx=saved['selected']
                assert idx is not None and idx not in labels
                result=disclose(c,facts,ids,idx)
                check(r['result'],result)
                labels[idx]=result['hit']
                rounds.append(saved)
            stop=json.loads(t['review']['receipt'])
            check(stop,plan(facts,ids,labels))
            assert stop['selected'] is None and t['review']['rank']==stop['rank']
        rank=c['swaps'][i] if i<32 else stop['rank']
        a=dict(ordered=[old.S[rank],old.S[1-rank]],id=series+'-'+str(i),at=10000+3000*i,
            enable=False,selected='none',rank=rank,draw=rank if i<32 else None,
            probabilities=[.5,.5] if i<32 else [1-rank,rank],
            joint=None if i<32 else stop['joint'],budget=dict(actions=1,modelTokens=0,maxCredits=2.2))
        check(json.loads(w['receipt']),a)
        r,truth,hit,_,work=old.native(w,i,a,c,seen)
        if i<32:
            ids.append(r['decision']['id'])
            facts.append((old.S.index(r['decision']['chosenModel']),bool(hit)))
        else:hits.append(hit)
        costs.append(work)
        m=w['meter']
        assert m.keys()==meter.keys() and all(isfinite(m[k]) and m[k]>=meter[k] for k in m)
        meter=m
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    total=fsum(costs)+.4*len(labels)+.001*cpu+.0001*wall
    assert total<=320 and cpu<=90000 and wall<=180000 and len(labels)<=8
    return facts,ids,labels,rounds,stop,hits,dict(cpuMs=cpu,wallMs=wall,allCredits=total)

def score(c,weights,n,online=False,stored=None):
    hits=[]
    expected=[]
    loss=[]
    ranks=[]
    for i,values in enumerate(c['values'][32:],32):
        q,k,_=decision(weights) if stored is None else (stored['joint'],stored['rank'],0)
        ranks.append(k)
        y=[0<=x<=1000 for x in values]
        chosen=k if c['draws'][i][1]<old.HI else 1-k
        hits.append(int(y[chosen]))
        expected.append(H*y[k]+(1-H)*y[1-k])
        loss.append(-log(q[2*y[0]+y[1]]))
        if online:
            raw=[w*likelihood(world,chosen,y[chosen]) for w,world in zip(weights,W)]
            z=fsum(raw)
            weights=[x/z for x in raw]
    return dict(hits=sum(hits),reads=n,net=(105*sum(hits)-22*64-4*n)/10,
        integrated=None if online else 10.5*fsum(expected)-2.2*64-.4*n,
        jointLogLoss=fsum(loss)/64,initial=ranks[0],changes=sum(x!=y for x,y in zip(ranks,ranks[1:])),
        path=hits)

def evaluate(c,t,digest,seen):
    facts,ids,labels,rounds,stop,hits,meter=validate(t,c,digest,seen)
    once={}
    while True:
        idx=plan(facts,ids,once,1)['selected']
        if idx is None:break
        once[idx]=disclose(c,facts,ids,idx)['hit']
    fixed={i:disclose(c,facts,ids,i)['hit'] for i in range(0,32,4)}
    keys=list(labels)
    # Deterministic permutation using only the precommitted opaque series key.
    order=sorted(keys,key=lambda i:shake_256((c['key']+'-'+str(i)).encode()).digest(16))
    shuffled={i:labels[j] for i,j in zip(keys,order)}
    controls=dict(review=labels,free={},once=once,fixed=fixed,shuffle=shuffled,
        online=labels,reset={},static={})
    scores={}
    for name,ys in controls.items():
        mass=[1/75]*75 if name in ('reset','static') else posterior(facts,ys)[1]
        scores[name]=score(c,mass,len(ys),name=='online',stop if name=='review' else None)
    assert scores['review']['path']==hits and scores['reset']==scores['static']
    prefix={}
    events=[]
    for r,(i,bit) in zip(rounds,labels.items(),strict=True):
        x=score(c,posterior(facts,prefix)[1],len(prefix))['integrated']
        prefix[i]=bit
        y=score(c,posterior(facts,prefix)[1],len(prefix))['integrated']
        opt=next(q for q in r['candidates'] if q['index']==i)
        event=dict(index=i,passProb=opt['pass'],observed=int(bit),immediate=opt['immediate'],
            actual=y-x,planned=r['best'])
        events.append(event)
    check(fsum(r['actual'] for r in events),scores['review']['integrated']-scores['free']['integrated'])
    return dict(key=c['key'],scores=scores,events=events,meter=meter)

def mean(xs):
    xs=list(xs)
    return fsum(xs)/len(xs)

def group(rows,arms):
    result={}
    for k in arms:
        active=[r['scores'][k] for r in rows]
        summary={m:mean(x[m] for x in active) for m in ('hits','reads','net','jointLogLoss','changes')}
        summary['integrated']=None if k=='online' else mean(x['integrated'] for x in active)
        result[k]=summary
    return result

def grade():
    data,spec,digest=load()
    assert {p.name for p in (HERE/'traces').iterdir()}=={c['key']+'.json.gz' for c in data['cases']}
    seen=set()
    rows=[]
    for c in data['cases']:
        row=evaluate(c,loadtrace(c['key']),digest,seen)
        meta=next(x for x in spec['cases'] if x['key']==c['key'])
        rows.append({**row,'source':meta['source'],'order':meta['order'],'repeat':meta['repeat']})
    arms=spec['arms']
    sources={str(i):group([r for r in rows if r['source']==i],arms) for i in data['eligible']}
    assert len(rows)==4*len(sources)
    pooled=group(rows,arms)
    def diff(v,k='free',field='integrated'):
        return v['review'][field]-v[k][field]
    delta={k:diff(v) for k,v in sources.items()}
    loo={k:mean(v for j,v in delta.items() if j!=k) for k in delta if len(delta)>1}
    gates=dict(enough=len(sources)>=5,net=diff(pooled,field='net')>1e-9,
        integrated=diff(pooled)>1e-9,majority=sum(v>1e-9 for v in delta.values())*2>len(delta),
        omissions=bool(loo) and min(loo.values())>1e-9,
        **{k:diff(pooled,k)>1e-9 for k in ['fixed','once','static']})
    events=[x for r in rows for x in r['events']]
    audit=dict(reads=len(events),rankChanges=sum(r['scores']['review']['initial']!=r['scores']['free']['initial'] for r in rows),
        negative=sum(x['actual']<0 for x in events),nonMyopic=sum(x['immediate']<=0 for x in events),
        immediateMSE=mean((x['actual']-x['immediate'])**2 for x in events) if events else None,
        zeroMSE=mean(x['actual']**2 for x in events) if events else None)
    return dict(inputs=digest,protocol=data['protocol'],gates=gates,passed=all(gates.values()),promotion=False,
        unit='work credits per series, excluding identical training actions',pooled=pooled,sources=sources,
        differences=delta,leaveOneOut=loo,audit=audit,series=rows)

if __name__=='__main__':
    report=grade()
    for k in ['gates','differences','audit','pooled']:print(k,report[k])
    dest=HERE/'scores.json'
    if sys.argv[1:]==['--record']:
        with dest.open('x',newline='\n') as f:json.dump(report,f,indent=2,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(dest.read_bytes()),report)
