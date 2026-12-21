"""Post-run paired accounting. Verify the lower bound against the separately
executed baseline every day. Withhold unchosen results until the policy and
archive-answer histories have been checked by grade_factorial."""
from grade_factorial import trace,read,emit
from factorial_oracle import ONLINE,LIMIT,LO,HI
import json

def panel(k,mode,baseline,control,stats):
    t=trace(k,mode)
    ref=baseline['audit']['proof']['decision']['choice']
    prev=actual=against_control=0
    min_actual=min_bound=0
    rows=[]
    due=set()
    suppressed=0
    for i in range(64,96):
        b=baseline['days'][i]
        l=control['days'][i]
        day=t['days'][i]
        req,ans=day['request'],day['witness']
        admission=json.loads(day['admission'])['plan']
        auth=admission['authorization']
        chosen=admission['selected']
        assert req['start']==prev and req['baseline']==ref and auth['baseline']==ref
        assert req['index']==i and auth['expires']==i+1 and auth['used']==req['used']+int(ans is not None)
        cost=4*int(ans is not None)
        gain=0
        expected=None
        if ans:
            q=req['next']
            assert q['index'] in due
            due.remove(q['index'])
            option=next(x for x in req['choices'] if x['question']==q)
            expected=option.get('gain')
            if mode=='duration':assert expected>1e-10
            held=mode in ('masked','learn') and not ans['qualifies']
            suppressed+=int(held)
            gain=105*int(not ans['qualifies'] and not held)
            assert option['pass' if ans['qualifies'] else 'fail']['choice']==chosen
        adjusted=prev+gain-cost
        assert auth['start']==adjusted
        if mode!='free':
            assert prev-cost>=-LIMIT
            assert adjusted-105*int(chosen!=ref)>=-LIMIT
        def hits(d):return sum(w['fact']['hit'] for w in d['windows'])
        delta=105*(hits(day)-hits(b))-cost
        other=105*(hits(day)-hits(l))-cost
        against_control+=other
        min_actual=min(min_actual,actual-cost)
        actual+=delta
        min_actual=min(min_actual,actual)
        # Count undisclosed ambiguous events from the actual path. Each one
        # can only change the shortfall by one baseline rescue.
        f=day['windows'][ref]['fact']
        if chosen!=ref and LO<=f['draw']<HI and not f['hit']:
            due.add(i)
        assert len(due)==len(day['state']['bound']['unresolved'])
        # The exact slack consists of unresolved or deliberately unreleased misses which would also
        # have failed under the frozen inspection. Each is counted once.
        slack=suppressed+sum(not baseline['days'][a]['windows'][ref]['fact']['hit'] for a in due)
        lower=actual-105*slack
        assert lower==day['state']['bound']['floor']
        assert day['state']['bound']['delta']==lower-adjusted
        min_bound=min(min_bound,lower,prev-cost)
        if mode!='free':assert -LIMIT<=lower<=actual
        prev=lower
        rows.append(dict(index=i,chosen=chosen,proposed=auth['proposed'],fallback=not auth['allowed'],
            read=req['next']['index'] if ans else None,price=cost/10,released=gain/10,
            predictedNet=expected,changedByAnswer=chosen!=req['stop'],unresolved=len(due),
            suppressed=suppressed,slack=slack*10.5,lower=lower/10,actual=actual/10,delta=delta/10,vsLimited=other/10))
    assert abs(actual/10-stats[mode]['logical']+stats['none']['logical'])<1e-8
    assert abs(against_control/10-stats[mode]['logical']+stats['limited']['logical'])<1e-8
    assert min(x['actual'] for x in rows+[dict(actual=0)])==stats[mode]['minPrefix']
    return dict(baseline=ref,lower=prev/10,worstFloor=min_bound/10,worstActual=min_actual/10,
        actual=actual/10,vsLimited=against_control/10,changes=sum(x['changedByAnswer'] for x in rows),
        released=sum(x['released'] for x in rows),rows=rows)

def main():
    stats=read('native')
    results=[]
    for k,s in enumerate(stats['panels']):
        b,l=trace(k,'none'),trace(k,'limited')
        results.append({m:panel(k,m,b,l,s) for m in ONLINE})
    for m in ONLINE:
        print(m,[(r[m]['actual'],r[m]['vsLimited'],r[m]['worstFloor'],r[m]['changes']) for r in results])
    emit('accounting',dict(postHoc=True,panels=results))

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
