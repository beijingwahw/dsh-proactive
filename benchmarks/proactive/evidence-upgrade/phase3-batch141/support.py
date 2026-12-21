"""Single-block evaluation using *only* logged payoffs, acquisition
propensities and pre-action contexts. No lookup of a hidden outcome."""
from pathlib import Path
from math import fsum,isfinite
import json,gzip,sys
HERE=Path(__file__).resolve().parent
NAMES=['none','inspect:s0','inspect:s1']
BANDS=[(-8.8,33.2),(-9.2,32.8),(-9.2,32.8)]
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
    return dict(acquire=buy(left['net'],right['net']),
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
    return dict(support=True,blocks=len(rows),maxWeight=max(weights),weightSum=a,sumSquares=b,
        ess=a*a/b,ipsMeanDifference=fsum(diff)/len(rows),bounds=[lo,hi],
        strictSignIdentified=lo>EPS or hi< -EPS,fullPolicyIdentified=False)


def collect():
    rows=[]
    ids=set()
    for f in sorted((HERE/'traces').glob('*-acquire.json.gz')):
        with gzip.open(f) as source:t=json.load(source)
        assert f.name==t['key']+'-acquire.json.gz'
        for i in range(32,96,4):
            group=t['windows'][i:i+4]
            first=json.loads(group[0]['receipt'])
            assert first['version']=='paired-acquisition.v1/acquire' and first['candidates']==NAMES
            assert first['id'] not in ids
            ids.add(first['id'])
            ps=first['probabilities']
            assert set(ps)==set(NAMES)
            p=[ps[k] for k in NAMES]
            validate(p)
            targets=laws(first)
            assert p==targets['acquire'] and min(p)>=1/16
            j=NAMES.index(first['selected'])
            assert j==first['acquisition']['choice']
            assert min(k for k in range(3) if first['acquisition']['draw']<2**48*sum(p[:k+1]))==j
            hits=0
            decisions=[]
            for offset,w in enumerate(group):
                a=json.loads(w['receipt'])
                if offset:assert a['probabilities']=={'none':1} and a['selected']=='none'
                r=w['saved']['records'][0]
                assert w['result']['decisionId']==r['decision']['id']
                assert r['task']['id']==a['id']
                assert w['result']['attempts']==int(offset==0 and j>0)
                hit=r['verdict']['goalAchieved']
                if type(hit)!=bool:raise ValueError('unknown goal')
                hits+=hit
                decisions.append(w['result']['decisionId'])
            rows.append(dict(series=t['key'],t=i,context=first,decisions=decisions,probabilities=p,
                chosen=j,targets=targets,returnValue=round(hits*10.5-8.8-.4*(j>0),1)))
    assert len(rows)==256
    estimates={k:evaluate(rows,k) for k in rows[0]['targets']}
    assert estimates['acquire']['ipsMeanDifference']==0
    return dict(scope='Target minus behavior per four-window block at logged acquire contexts. Same continuation. IPS descriptive only. Bounds use missing candidate payoffs, not confidence intervals.',
        payoffBounds=BANDS,estimates=estimates,events=rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    for bad in (None,[],[.5,.5,None],[0,0,0],[.25,.25,.25],[True,0,0]):
        try:validate(bad)
        except ValueError:continue
        raise AssertionError('missing probability accepted')
    assert not evaluate([dict(chosen=0,probabilities=[1,0,0],targets=dict(x=[0,1,0]))],'x')['support']
    out=collect()
    for k,s in out['estimates'].items():print(k,s)
    p=HERE/'support.json'
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(out,f,indent=2,allow_nan=False)
    else:assert not sys.argv[1:] and json.loads(p.read_bytes())==json.loads(json.dumps(out))
