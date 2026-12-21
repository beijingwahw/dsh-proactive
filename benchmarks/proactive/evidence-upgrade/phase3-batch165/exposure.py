"""Independent prefix test for already executed frozen alternatives.
The bound is recomputed from compatible worlds before using hidden labels."""
from grade_value import trace,read,emit,check,LO,HI,HERE,GRID
from itertools import product
import json,subprocess

STATES=list(product((False,True),repeat=2))
BINS=[0,LO-1,LO,HI-1,HI,GRID-1]


def run(action,v,d):
    f=action%2
    observed=v[f] if action>=2 else None
    j=1-f if d>=(LO if observed is False else HI) else f
    return j,v[j],observed


def minimum(a,b,fact=None):
    return min(run(a,v,d)[1]-run(b,v,d)[1] for v in STATES for d in (BINS if fact is None else [fact['draw']])
               if fact is None or run(a,v,d)==(fact['chosen'],fact['hit'],fact['inspected']))


def actions(t):
    d=t['audit']['proof']['decision']
    return [f+2*(j==d['choice']) for j,f in enumerate(d['first'])]


def panel(k,path,data):
    ref=trace(k,'none')
    alt=trace(k,'lookahead')
    a,b=actions(alt),actions(ref)
    cost=4*len(alt['audit']['proof']['steps'])
    assert len(path)==32 and len(a)==len(b)==len(data)
    reserve=-105*sum(minimum(x,y) for x,y in zip(a,b,strict=True))
    floor=actual=-cost
    changes=0
    rows=[]
    for i,record in enumerate(path,64):
        allowed=floor-reserve>=-113
        t=alt if allowed else ref
        d=t['audit']['proof']['decision']
        check(record['decision'],dict(index=i,before=floor,reserve=reserve,allowed=allowed,
            selected=dict(first=d['first'],choice=d['choice'])))
        changes+=int(allowed and a!=b)
        visible=[w['fact'] for w in t['days'][i]['windows']]
        played=a if allowed else b
        delta=105*sum(minimum(x,y,f) for x,y,f in zip(played,b,visible,strict=True))
        floor+=delta
        check(record['state'],dict(cursor=i+1,delta=delta,floor=floor))
        for x,y,f,c in zip(played,b,visible,data,strict=True):
            v=[z<=1000 for z in c['values'][i]]
            draw=c['draws'][i][1]
            assert run(x,v,draw)==(f['chosen'],f['hit'],f['inspected']) and draw==f['draw']
            actual+=105*(run(x,v,draw)[1]-run(y,v,draw)[1])
        assert -113<=floor<=actual
        rows.append(dict(day=i,allowed=allowed,floor=floor/10,actual=actual/10))
    return dict(changes=changes,logical=actual/10,floor=floor/10,path=rows)


def main():
    result=json.loads(subprocess.check_output(['node','--import','tsx',str(HERE/'exposure.mjs')]))
    paths=result['panels']
    menus=[[i%2+2*(i<4),(i>>1)%2+2*(i>=4)] for i in range(8)]
    for item,(a,b) in zip(result['checks'],product(menus,repeat=2),strict=True):
        assert item['reserve']==-105*sum(minimum(x,y) for x,y in zip(a,b,strict=True))
        expect=[]
        for z,d in product(range(16),BINS):
            delta=0
            for j,(x,y) in enumerate(zip(a,b,strict=True)):
                v=[bool(z&(1<<(2*j+r))) for r in (0,1)]
                chosen,hit,inspected=run(x,v,d)
                bound=minimum(x,y,dict(draw=d,chosen=chosen,hit=hit,inspected=inspected))
                assert bound<=hit-run(y,v,d)[1]
                delta+=bound*105
            expect.append(delta)
        assert item['deltas']==expect
    print('Verified 64 allocations and 6144 observed two-stream cases.')
    assert len(paths)==4
    data=read('inputs')
    rows=[panel(k,path,data['cases'][k::4]) for k,path in enumerate(paths)]
    print('Exploratory only. Limit 11.3 per panel. Changes, observed and lower:',
          [(x['changes'],x['logical'],x['floor']) for x in rows])
    emit('exposure',dict(postHoc=True,deploy=False,limitPerPanel=11.3,panels=rows))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    main()
