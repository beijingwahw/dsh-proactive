"""Post-hoc, fixed exogenous histories only. A telescoping policy contrast.
For t = 32..95, use full through t-1 and baseline thereafter. Change only
the boundary action to full and continue with the baseline on *its own*
feedback. These increments must add exactly to the native paired difference.
"""
from score import read,emit,plan,consume,start,trace,check,forecast
from oracle import dispatch,bit
from math import fsum
import json

def step(s,c,i,a):
    d=c['draws'][i][1]
    truth=2*int(c['values'][i][0]<=1000)+int(c['values'][i][1]<=1000)
    k,h,sym=dispatch(a['action'],truth,d)
    paid=a['action']>=2
    extra=bool(bit(truth,a['first'])) if paid else None
    assert consume(s,a,k,h,extra,d,0)['symbol']==sym
    return [a['choice'],a['first'],k,h]

def totals(path):
    return (sum(x[3] for x in path),sum(bool(x[0]) for x in path))

def evaluate(c,row):
    s=start('full')
    full=row['scores']['full']['path']
    baseline=row['scores']['baseline']['path']
    native=trace(c['key'],'full')
    overrides=[]
    previous=baseline
    for i,w in enumerate(native['windows']):
        a=json.loads(w['receipt'])
        check(a['joint'],forecast(s['rows'],s['mass']))
        if a['action']!=a['reference']:
            assert a['drought'] and a['reference']<2 and i>=32
            # The current hybrid has the full prefix and takes baseline next.
            assert previous[:i]==full[:i]
            assert previous[i][:2]==[0,a['reference']]
            alt=s.copy()
            assert step(alt,c,i,a)==full[i]
            changed=full[:i+1]
            for j in range(i+1,96):
                changed.append(step(alt,c,j,plan(alt,j,0,'baseline')))
            before,after=totals(previous[i:]),totals(changed[i:])
            now=full[i][3]-previous[i][3]
            netHits=after[0]-before[0]
            reads=after[1]-before[1]
            hidden=sum(min(v)<=1000 for v in c['values'][i-4:i])
            overrides.append(dict(key=c['key'],owner=row['owner'],index=i,
                kind='patrol' if a['choice'] else 'rotate',unseenPassWindows=hidden,
                first=a['first'],reference=a['reference'],previousActual=a['last'],now=now,
                predicted=round(a['oneStep'][a['action']]['net']-a['oneStep'][a['reference']]['net'],10),
                future=netHits-now,reads=reads,logical=(105*netHits-4*reads)/10))
            previous=changed
        assert step(s,c,i,a)==full[i]
    assert previous==full
    check(fsum(x['logical'] for x in overrides),float(row['scores']['full']['logical']-row['scores']['baseline']['logical']))
    return overrides

def grade():
    scores=read('scores')
    cases={c['key']:c for c in read('inputs')['cases']}
    items=[item for row in scores['series'] for item in evaluate(cases[row['key']],row)]
    def group(sub):
        return dict(count=len(sub),**{k:round(fsum(x[k] for x in sub),8) for k in ['predicted','now','future','reads','logical']})
    groups={k:group([x for x in items if x['kind']==k]) for k in ['patrol','rotate']}
    for k,f in [('hidden',True),('bothFailed',False)]:
        groups[k]=group([x for x in items if bool(x['unseenPassWindows'])==f])
    A,B=scores['pooled']['full'],scores['pooled']['baseline']
    total=group(items)
    assert total['count']==A['rotated']+A['forced'] and total['reads']==A['reads']-B['reads']
    assert total['now']+total['future']==A['hits']-B['hits']
    check(total['logical'],float(A['logical']-B['logical']))
    print(total,groups)
    return dict(postHoc=True,order='full-prefix-baseline-suffix',total=total,groups=groups,items=items)

if __name__=='__main__':emit('attribution',grade())
