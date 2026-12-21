"""When can any reweighting of the same four writes change the next priority?
Only the prediction boundary is certified. This is not a downstream value bound."""
from audit import read,plan,consume,start,mix,b,old,check,emit,trace
from math import fsum
from statistics import median
import json

def collect(c,source,n,native):
    rows=[]
    state=start('adaptive')
    for i in range(96):
        a=plan(state,i,c['swaps'][i] if i<32 else 0,'adaptive')
        d=c['draws'][i][1]
        extra=c['values'][i][a['first']] if a['choice'] else None
        role=a['first']^int(d>=(old.LO if extra is not None and extra>1000 else old.HI))
        value=c['values'][i][role]
        if i>=32 and i%4==0:
            origin=i
            likelihood=[1.]*4
            label=None
        if i>=32 and i%4!=0 and state['testRole']==role:
            # Track the entire product independently of sequential normalization.
            for z,q in enumerate(a['branches']):
                likelihood[z]*=q['p'][role] if value<=1000 else 1-q['p'][role]
        previous=state
        state,x=consume(state,a,role,value,extra,d,0)
        if i<32:continue
        if i%4==0:label=x['routes'][-1]
        if not x['committed'] or x['testRole'] is None:continue
        expected=[p/fsum(likelihood) for p in likelihood]
        check(x['posterior'],expected)
        if native:check(native[i]['result']['state']['posterior'],expected)
        if i==95:continue
        # Recreate the four possible posteriors before merging. Condition each
        # on the same actual evidence, including the end-of-block update.
        branch=[]
        for pair in previous['bank']:
            w=pair.copy()
            w[role]=b.observe(w[role],b.symbol(value,False),False)[1]
            branch.append([b.mean(b.move(r)) for r in w])
        base=mix([.25]*4,branch)
        adaptive=mix(expected,branch)
        nxt=plan(state,i+1,0,'adaptive')
        check(nxt['p'],adaptive)
        if native:check(json.loads(native[i+1]['receipt'])['p'],adaptive)
        gaps=[r[1]-r[0] for r in branch]
        can=min(gaps)<=1e-12<max(gaps)
        crossed=b.choose(base)!=b.choose(adaptive)
        assert not crossed or can
        rows.append(dict(batch=n,source=source,key=c['key'],i=origin,support=x['support'],symbol=label,
            weightTV=fsum(abs(v-.25) for v in expected)/2,
            minGap=min(gaps),maxGap=max(gaps),baseGap=base[1]-base[0],adaptiveGap=adaptive[1]-adaptive[0],
            shift=abs((adaptive[1]-adaptive[0])-(base[1]-base[0])),can=can,crossed=crossed))
    return rows

def summary(rows):
    supported=[r for r in rows if r['support']]
    return dict(n=len(rows),supported=len(supported),possible=sum(r['can'] for r in rows),
        possibleSupported=sum(r['can'] for r in supported),crossed=sum(r['crossed'] for r in rows),
        meanTV=fsum(r['weightTV'] for r in supported)/len(supported) if supported else None,
        medianShift=median(r['shift'] for r in supported) if supported else None,
        medianGap=median(abs(r['baseGap']) for r in supported) if supported else None)

def grade():
    rows=[]
    for n in range(145,152):
        prefix='../phase3-batch'+str(n)+'/'
        data=read(prefix+'inputs')
        meta={x['key']:x for x in read(prefix+'protocol')['cases']}
        for c in data['cases']:
            native=trace(c['key'],'adaptive')['windows'] if n==151 else None
            rows.extend(collect(c,meta[c['key']]['source'],n,native))
    return dict(historical=summary([r for r in rows if r['batch']!=151]),
        heldout=summary([r for r in rows if r['batch']==151]),events=rows)

if __name__=='__main__':
    x=grade()
    print(x['historical'],x['heldout'])
    emit('geometry',x)
