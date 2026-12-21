"""Independent filtered-belief calculation, conditioning on the first future singleton arrival."""
from functools import lru_cache
from cohort import prior
from reference import reference_plan

truth = prior(80,'score')


def classify(decl, version):
    result = truth.truth(decl,version)
    if result is None:return 'absent' if decl is None else 'unsupported'
    return 'allowed' if result else 'excluded'


def backup(p, q, lo, hi, h, price):
    @lru_cache(None)
    def values(remaining, belief):
        result = 0
        for delay in range(1,remaining+1):
            read, skip = action(remaining-delay, belief)
            result += q*((1-q)**(delay-1))*max(read,skip)
        return result
    def action(remaining, belief):
        skip = values(remaining, (1-belief)*lo+belief*hi)
        read = belief-price+belief*values(remaining,hi)+(1-belief)*values(remaining,lo)
        return read,skip
    return action(h,p)


def forecast(calendar,i,paid,arm,price):
    w=calendar[i]
    observed=[r for r in paid if r.get('visible',True)]
    model,_,pred,g,l=reference_plan(w,observed,'range' if arm=='active' else arm,price,i,classify)
    named=w['candidates'][0]['name']
    p=pred[named]
    terms=None
    if arm in ('active','range') and w['evaluation'] and len(w['candidates'])==1 and model=='@skip' and 0<p<price:
        prior_weeks=calendar[max(0,i-24):i]
        q=(1+sum([c['name'] for c in v['candidates']]==[named] for v in prior_weeks))/(2+len(prior_weeks))
        # Group by consumer, then restore event-time order for receipt attribution.
        names={r['name'] for r in observed}
        pairs=[]
        for name in names:
            same=[r for r in observed if r['name']==name]
            pairs.extend((a,b) for a,b in zip(same,same[1:])
                if 0 < b['index']-a['index'] <= 12 and a['upstream'].split('.')[0]==b['upstream'].split('.')[0])
        pairs.sort(key=lambda pair:pair[1]['index'])
        def rate(bit):
            outcomes=[b['hit'] for a,b in pairs if a['hit']==bit]
            return (1+bit+sum(outcomes))/(3+len(outcomes))
        lo,hi=rate(0),rate(1)
        h=min(12,len(calendar)-i-1)
        read,skip=backup(p,q,lo,hi,h,price)
        terms=dict(name=named,p=p,q=q,theta0=lo,theta1=hi,horizon=h,transitions=len(pairs),
                   pairs=[[a['id'],b['id']] for a,b in pairs],readQ=read,skipQ=skip,advantage=read-skip)
        if arm=='active' and read-skip>1e-12:model=named
    return model,dict(globalOrigins=g,localOrigins=l,lookahead=terms),pred
