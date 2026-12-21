"""Post hoc paired continuations on exogenous revisions.
Hold the first action, the final two-step commitment mechanism and the native
draws fixed. Choose the second action before vs after the first observation.
The blind rule still learns both observations for the final two tasks.
"""
from score import read,emit,check,trace,consume,start,plan,forecast
from oracle import bit,update,dispatch,choose
from math import fsum
from collections import Counter
import json

def settle(s,c,i,a):
    d=c['draws'][i][1]
    z=2*int(c['values'][i][0]<=1000)+int(c['values'][i][1]<=1000)
    role,hit,symbol=dispatch(a['action'],z,d)
    inspection=bool(bit(z,a['first'])) if a['choice'] else None
    state=consume(s,a,role,hit,inspection,d,0)
    assert state['symbol']==symbol
    return [a['choice'],a['first'],role,hit]

def value(r):
    return (105*sum(x[3] for x in r)-22*len(r)-4*sum(bool(x[0]) for x in r))/10

def follow(s,c,i,second):
    # This branch sees the real first observation only AFTER choosing second.
    # It can still use both when committing the final two actions.
    clone=s.copy()
    a=dict(action=second,first=second%2,choice=max(0,second-1),index=i,mode='adaptive')
    path=[settle(clone,c,i,a)]
    for j in [i+1,i+2]:
        path.append(settle(clone,c,j,plan(clone,j,0,'adaptive')))
    return path

def compare(c,expanded,expected):
    s=start('adaptive',expanded)
    native=trace(c['key'],'adaptive','edge-traces' if expanded else 'traces')
    for i in range(32):
        assert settle(s,c,i,plan(s,i,c['swaps'][i],'adaptive'))==expected[i]
    out=[]
    for i in range(32,96,4):
        a=json.loads(native['windows'][i]['receipt'])
        check(a['joint'],forecast(s['rows'],s['mass']))
        current=a['quote']['options'][a['action']]
        choices={r['next'] for r in current['branches']}
        n=2 if a['choice'] else 4
        options=[0.]*n
        # Each column is a single second action applied in ALL branches.
        for branch in current['branches']:
            child=s.copy()
            child['mass']=update(s['rows'],s['mass'],branch['symbol'])
            child['used']=bool(a['choice'])
            q=plan(child,i+1,0,'adaptive')['quote']
            assert branch['next']==q['action'] and len(q['options'])==n
            for j,x in enumerate(q['options']):
                options[j]+=x['net']*branch['prob']
        common=choose(options)
        premium=current['net']-(10.5*current['now']-2.2-.4*bool(a['choice']))-options[common]
        assert premium>=-2e-10
        assert settle(s,c,i,a)==expected[i]
        blind=follow(s,c,i+1,common)
        seen=expected[i+1:i+4]
        actual=json.loads(native['windows'][i+1]['receipt'])['action']
        assert seen==follow(s,c,i+1,actual)
        for j in range(i+1,i+4):
            assert settle(s,c,j,plan(s,j,0,'adaptive'))==expected[j]
        out.append(dict(index=i,firstAction=a['action'],choices=sorted(choices),
            purchaseContingent=len({k>=2 for k in choices})>1,blind=common,actual=actual,
            predicted=round(premium,10),realized=round(value(seen)-value(blind),3),
            second=seen[0][3]-blind[0][3],later=sum(x[3]-y[3] for x,y in zip(seen[1:],blind[1:])),
            reads=int(bool(seen[0][0]))-int(bool(blind[0][0]))))
    return out

def report():
    out=dict(postHoc=True)
    cases={c['key']:c for c in read('inputs')['cases']}
    for name,expanded in [('scores',False),('edge-scores',True)]:
        series=read(name)['series']
        paths={item['key']:compare(cases[item['key']],expanded,item['scores']['adaptive']['path']) for item in series}
        allrows=[x for path in paths.values() for x in path]
        diff=[x for x in allrows if x['actual']!=x['blind']]
        count=Counter(x['realized'] for x in diff)
        totals={k:round(fsum(x[k] for x in allrows),8) for k in ['predicted','realized','second','later','reads']}
        groups={i:round(fsum(x['realized'] for item in series if item['owner']==i for x in paths[item['key']]),2)
                for i in sorted({item['owner'] for item in series})}
        summary=dict(**totals,contingent=sum(len(x['choices'])>1 for x in allrows),
            purchaseContingent=sum(x['purchaseContingent'] for x in allrows),different=len(diff),
            outcomes={str(k):v for k,v in count.items()},byOwner=groups)
        print(name,summary)
        out[name]=dict(summary=summary,rows=paths)
    return out

if __name__=='__main__':
    emit('intervention',report())
