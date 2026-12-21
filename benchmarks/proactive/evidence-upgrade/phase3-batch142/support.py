"""Single-block evaluation using *only* logged payoffs, acquisition
propensities and pre-action contexts. No lookup of a hidden outcome."""
from pathlib import Path
from math import fsum,isfinite
import json,gzip,sys
HERE=Path(__file__).resolve().parent
NAMES=['none','inspect:s0','inspect:s1']
BANDS=[(-36.4,132.8),(-36.8,132.4),(-36.8,132.4)]
EPS=1e-10


def laws(a):
    left,right=a['acquisition']['forecast']['options']
    def side(x,y):
        return [0,.5,.5] if abs(x-y)<=EPS else [0,.875,.125] if x>y else [0,.125,.875]
    def buy(x,y,force=False):
        if not force and max(x,y)<=EPS:return [.875,.0625,.0625]
        if abs(x-y)<=EPS:return [.0625,.46875,.46875]
        return [.0625,.875,.0625] if x>y else [.0625,.0625,.875]
    impact=[o['change'] if o['net']>EPS else -1 for o in [left,right]]
    v=a['acquisition']['contrast']
    def choose(key):
        if min(impact)<0:return buy(*impact,force=max(impact)>=0)
        return buy(v[key],0,force=True)
    return dict(horizon=choose('total'),short=choose('near'),acquire=buy(left['net'],right['net']),
        myopic=buy(10.5*left['direct']-.4,10.5*right['direct']-.4),
        impact=buy(*impact,force=max(impact)>=0),tree=side(left['total'],right['total']),
        entropy=side(-abs(.5-left['pass']),-abs(.5-right['pass'])),
        fair=[0,.5,.5],uniform=[.25,.375,.375],noRead=[1,0,0])


def validate(p):
    if type(p)!=list or len(p)!=3 or not all(type(v) in (float,int) and isfinite(v) and 0<=v<=1 for v in p) or fsum(p)!=1:
        raise ValueError('missing or invalid law')


def evaluate(rows,target):
    weights=[]
    diff=[]
    low=[]
    high=[]
    for r in rows:
        p,q=r['probabilities'],r['targets'][target]
        validate(p)
        validate(q)
        j=r['chosen']
        if not 0<=j<=2 or not p[j]>0:raise ValueError('impossible choice')
        if any(b and not a for a,b in zip(p,q)):
            return dict(support=False,identified=False,reason='uncovered action')
        reward=r['returnValue']
        if not BANDS[j][0]-EPS<=reward<=BANDS[j][1]+EPS:raise ValueError('payoff outside bounds')
        w=q[j]/p[j]
        weights.append(w)
        diff.append((w-1)*reward)
        for k in range(3):
            l,u=BANDS[k] if k!=j else (reward,reward)
            d=q[k]-p[k]
            low.append(min(l*d,u*d))
            high.append(max(l*d,u*d))
    a=fsum(weights)
    b=fsum(x*x for x in weights)
    if b==0:return dict(support=True,identified=False,reason='zero empirical overlap')
    lo,hi=fsum(low)/len(rows),fsum(high)/len(rows)
    ess=a*a/b
    usable=ess>=30 and max(weights)<=16
    sign=lo>EPS or hi< -EPS
    reason='insufficient overlap' if not usable else None if sign or lo==hi==0 else 'interval includes zero'
    return dict(support=True,blocks=len(rows),maxWeight=max(weights),weightSum=a,sumSquares=b,
        ess=ess,usable=usable,ipsMeanDifference=fsum(diff)/len(rows) if usable else None,bounds=[lo,hi],
        strictSignIdentified=sign,reason=reason,fullPolicyIdentified=False)


def collect():
    rows=[]
    ids=set()
    for f in sorted((HERE/'traces').glob('*-horizon.json.gz')):
        with gzip.open(f) as source:t=json.load(source)
        assert f.name==t['key']+'-horizon.json.gz'
        for i in range(32,96,16):
            group=t['windows'][i:i+16]
            first=json.loads(group[0]['receipt'])
            assert first['version']=='paired-horizon.v1/horizon' and first['candidates']==NAMES
            assert first['id'] not in ids
            ids.add(first['id'])
            ps=first['probabilities']
            assert set(ps)==set(NAMES)
            p=[ps[k] for k in NAMES]
            validate(p)
            targets=laws(first)
            assert p==targets['horizon'] and min(p)>=1/16
            j=NAMES.index(first['selected'])
            assert j==first['acquisition']['choice']
            assert min(k for k in range(3) if first['acquisition']['draw']<2**48*sum(p[:k+1]))==j
            hits=reads=0
            decisions=[]
            for offset,w in enumerate(group):
                a=json.loads(w['receipt'])
                if offset%4:assert a['probabilities']=={'none':1} and a['selected']=='none'
                r=w['saved']['records'][0]
                assert w['result']['decisionId']==r['decision']['id']
                assert r['task']['id']==a['id']
                read=int(a['selected']!='none')
                assert w['result']['attempts']==read
                if not offset:assert read==int(j>0)
                elif offset%4==0:
                    assert 'contrast' not in a['acquisition']
                    expected=[o['change'] if o['net']>EPS else -1 for o in a['acquisition']['forecast']['options']]
                    x,y=expected
                    law=[14,1,1] if max(expected)<0 else [1,7.5,7.5] if abs(x-y)<=EPS else [1,14,1] if x>y else [1,1,14]
                    assert a['acquisition']['parts']==law
                reads+=read
                hit=r['verdict']['goalAchieved']
                if type(hit)!=bool:raise ValueError('unknown goal')
                hits+=hit
                decisions.append(w['result']['decisionId'])
            rows.append(dict(series=t['key'],t=i,context=first,decisions=decisions,probabilities=p,
                chosen=j,targets=targets,returnValue=round(hits*10.5-35.2-.4*reads,1)))
    assert len(rows)==4*len(json.loads((HERE/'inputs.json').read_bytes())['cases'])
    estimates={k:evaluate(rows,k) for k in rows[0]['targets']}
    assert estimates['horizon']['bounds']==[0.,0.] and estimates['horizon']['ipsMeanDifference'] in (0,None)
    return dict(scope='Target minus behavior per 16-window block at logged horizon contexts. Only first choice changes, subsequent opportunities follow impact. IPS descriptive only. Usable flags ESS >= 30 and observed weights <= 16. No population claim. Bounds use missing candidate payoffs, not confidence intervals.',
        payoffBounds=BANDS,estimates=estimates,events=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    for bad in (None,[],[.5,.5,None],[0,0,0],[.25,.25,.25],[True,0,0]):
        try:validate(bad)
        except ValueError:continue
        raise AssertionError('missing probability accepted')
    assert not evaluate([dict(chosen=0,probabilities=[1,0,0],targets=dict(x=[0,1,0]))],'x')['support']
    rare=dict(chosen=1,probabilities=[.5,.25,.25],targets=dict(x=[0,1,0]),returnValue=-36.8)
    small=evaluate([rare],'x')
    assert not small['usable'] and small['ipsMeanDifference'] is None and small['ess']==1
    for wrong in (-36.81,132.41,float('nan')):
        try:evaluate([dict(rare,returnValue=wrong)],'x')
        except ValueError:continue
        raise AssertionError('invalid payoff accepted')
    out=collect()
    for k,s in out['estimates'].items():print(k,s)
    p=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(p.read_bytes())==json.loads(json.dumps(out))
