"""Local fixed-file interventions and the downstream effect via switching
from full to no further purchases at each boundary. The two estimands differ.
Only the evaluator can see the hidden opposite label."""
from math import fsum
from reference import load,read,check,old,expected,symbol,observe,move,block,choose
from score import trace,verify

def evaluate(c,r):
    t=trace(c['key'],'full')
    hits=[tuple(int(0<=v<=1000) for v in pair) for pair in c['values']]
    def empirical(i,k):
        return hits[i][k^int(c['draws'][i][1]>=old.HI)]
    def suffix(after,start,rank):
        # Start at the next window with the current purchase suppressed.
        # Between decisions learn exactly one outcome per verified execution.
        mass=[w[:] for w in after]
        output=[]
        for i in range(start,96):
            k=rank^int(c['draws'][i][1]>=old.HI)
            output.append(int(hits[i][k]))
            _,mass[k]=observe(mass[k],symbol(c['values'][i][k],False),False)
            if i%4==3:rank=choose(list(map(block,mass)))
            mass=list(map(move,mass))
        return output

    rows=[]
    paths=[]
    for i in range(31,92,4):
        w=t['windows'][i]
        q=w['result']['offer']['quote']
        action=w['result']['fact']['role']
        other=q['other']
        assert other==1-action
        branch=q['branches'][symbol(c['values'][i][other],False)]
        skip=q['rank']
        buy=branch['rank']
        def total(k):
            return sum(empirical(j,k) for j in range(i+1,i+5))
        def mean(k):
            return fsum(expected(hits[j],k) for j in range(i+1,i+5))
        def pay(k):return 10.5*total(k)-2.2*4
        observed=pay(buy)-.4 if q['read'] else pay(skip)
        native=r['scores']['full']['path'][i+1:i+5]
        assert all(x[0]==(buy if q['read'] else skip) for x in native)
        check(observed,10.5*sum(x[2] for x in native)-8.8-.4*int(q['read']))
        # Stop before this offer: recover last state and use only its paid-for history.
        before=[v[:] for v in t['windows'][i-1]['result']['state']['mass']]
        _,before[action]=observe(before[action],symbol(c['values'][i][action],False),False)
        assert skip==choose(list(map(block,before)))
        continuation=suffix(list(map(move,before)),i+1,skip)
        prefix=r['scores']['full']['path'][32:i+1]
        path=[v[2] for v in prefix]+continuation
        assert len(path)==64
        paths.append((sum(path),sum(x['paid'] for x in rows)))
        rows.append(dict(i=i,context=dict(decision=w['result']['fact']['decisionId'],receipt=w['receipt'],
            executed=w['result']['fact'],offer=q),paid=q['read'],observed=observed,
            predicted=q['net'],actual=pay(buy)-pay(skip)-.4,conditional=10.5*(mean(buy)-mean(skip))-.4,
            changed=skip!=buy,stopRank=skip,readRank=buy))
        if i==31:assert path==[a[2] for a in r['scores']['free']['path'][32:]]
    paths.append((r['scores']['full']['hits'],r['scores']['full']['reads']))
    assert paths[0][0]==r['scores']['free']['hits']
    for row,(h0,n0),(h1,n1) in zip(rows,paths[:-1],paths[1:],strict=True):
        row['suffixNet']=(105*(h1-h0)-4*(n1-n0))/10
        assert n1-n0==int(row['paid'])
        if not row['paid']:assert row['suffixNet']==0
    check(fsum(a['suffixNet'] for a in rows),
        r['scores']['full']['logicalNet']-r['scores']['free']['logicalNet'])
    return rows

def grade():
    data,_,digest=load()
    scored=read('scores')
    assert scored['inputs']==digest
    series=[]
    for c,r in zip(data['cases'],scored['series'],strict=True):
        assert c['key']==r['key']
        series.append(dict(key=c['key'],source=r['source'],events=evaluate(c,r)))
    allrows=[row for s in series for row in s['events']]
    def stats(rows):
        n=len(rows)
        return dict(n=n,changes=sum(r['changed'] for r in rows),wins=sum(r['actual']>0 for r in rows),
            predicted=fsum(r['predicted'] for r in rows),net=fsum(r['actual'] for r in rows),
            conditional=fsum(r['conditional'] for r in rows),
            loss=fsum((r['predicted']-r['actual'])**2 for r in rows)/n if n else None,
            zero=fsum(r['actual']**2 for r in rows)/n if n else None,
            suffix=fsum(r['suffixNet'] for r in rows))
    return dict(unit='work-credit',local=stats(allrows),paid=stats([r for r in allrows if r['paid']]),
        declined=stats([r for r in allrows if not r['paid']]),series=series)

if __name__=='__main__':
    result=grade()
    print({k:v for k,v in result.items() if k!='series'})
    verify('credit',result)
