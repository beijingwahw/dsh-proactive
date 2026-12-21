"""Independent October-prior B148 delayed-reader transfer calculation.
No labels of the unchosen file are used to decide whether to access it."""
from reference import old,check,read,b,load
from score import verify
from math import log,fsum

def replay(c,active):
    states=b.initialize('free')
    last=0
    source=None
    reserved=reads=hits=0
    events={}
    def event(i):return events.setdefault(i,dict(i=i,deferred=False,resolved=None,skipped=None))
    for i,pair in enumerate(c['values']):
        k=(c['swaps'][i] if i<32 else last)^int(c['draws'][i][1]>=old.HI)
        hit=pair[k]<=1000
        if i>=32:hits+=int(hit)
        if source and k==source['role']:
            support+=1
            p,r=b.mean(states[k]),b.mean(skip[k])
            lg+=log(p/r if hit else (1-p)/(1-r))
            bg+=(hit-r)**2-(hit-p)**2
        y=b.symbol(pair[k],False)
        _,states[k]=b.observe(states[k],y,False)
        if source:
            _,skip[k]=b.observe(skip[k],y,False)
            if i==source['index']+3 and invariant and source['index']<91 and support>=1:
                # Materialize the write by replaying from the original time
                # ONLY when the observable support test passes.
                event(i)['resolved']=source
                reads+=1
                states=prefix[:]
                role=source['role']
                v=b.symbol(c['values'][i-3][role],False)
                _,states[role]=b.observe(states[role],v,False)
                lg=bg=0.
                for j in range(i-2,i+1):
                    states=list(map(b.move,states))
                    chosen=last^int(c['draws'][j][1]>=old.HI)
                    observation=c['values'][j][chosen]
                    success=observation<=1000
                    if chosen==role:
                        p,r=b.mean(states[role]),b.mean(no_write[j])
                        lg+=log(p/r if success else (1-p)/(1-r))
                        bg+=(success-r)**2-(success-p)**2
                    _,states[chosen]=b.observe(states[chosen],b.symbol(observation,False),False)
            if i==source['index']+4:
                accept=source['index']<91 and support>=2 and lg>1e-10 and bg>1e-10
                if invariant and source['index']+3 not in events:
                    assert not accept
                    event(i)['skipped']=source
                if not accept:states=skip
                source=None
        if i in range(31,92,4):
            o=b.offer(states,'full',1-k,16-reserved,0)
            last=o['rank']
            if active and c['coins'][(i-31)//4]<(7/8 if o['net']>1e-10 else 1/8)*old.GRID:
                reserved+=1
                source=dict(index=i,role=1-k,decision='d'+str(i),operation='o'+str(i))
                lg=bg=0.
                support=0
                prefix=states[:]
                skip=states[:]
                no_write={}
                invariant=all(x['rank']==last for x in o['branches'])
                if invariant:event(i)['deferred']=True
                else:
                    v=b.symbol(pair[1-k],False)
                    _,states[1-k]=b.observe(states[1-k],v,False)
                    last=o['branches'][v]['rank']
                    reads+=1
        states=list(map(b.move,states))
        if source:
            skip=list(map(b.move,skip))
            no_write[i+1]=skip[source['role']]
    assert source is None
    return dict(hits=hits,reservations=reserved,reads=reads,released=reserved-reads,events=list(events.values()))

def grade():
    data,_,_=load()
    t=read('transfer')
    results=[]
    for c,r in zip(data['cases'],t['cases'],strict=True):
        x=dict(**replay(c,True),baseline=replay(c,False)['hits'],key=c['key'])
        check(r,x)
        results.append(x)
    sums={k:sum(x[k] for x in results) for k in ['hits','reservations','reads','baseline','released']}
    assert len(t['rows'])==64
    for row in t['rows']:
        assert row['released']+row['reads']==row['reservations']
        check(row['vsFree'],(105*(row['hits']-row['baseline'])-4*row['reads'])/10)
    return dict(**sums,logicalDifference=(105*(sums['hits']-sums['baseline'])-4*sums['reads'])/10,
        mean=fsum(r['vsFree'] for r in t['rows'])/64,wins=sum(r['vsFree']>0 for r in t['rows']),
        losses=sum(r['vsFree']<0 for r in t['rows']),leastSaved=min(r['released'] for r in t['rows']),
        meanSaved=fsum(r['released'] for r in t['rows'])/64)

if __name__=='__main__':
    result=grade()
    print(result)
    verify('transfer-score',result)
