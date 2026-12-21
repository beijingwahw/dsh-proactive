"""Reconstruct the reference path without trusting the host or its labels."""
from math import fsum,isfinite
import json,gzip
from reference import HERE,check,native_hash,js,old,load,read
from oracle import decision,step,UNIFORM
from score import verify
GRID=2**48
LO,HI=GRID//20,(19*GRID)//20
MODES=['guard','free']

def plan(last,i,c,mode,series,prev,spent):
    x=decision(last['mass'],i,c,'free',series,prev,last)
    fields=['version','mode','index','model','joint','preferred','first','candidates','choice','parts',
            'probabilities','order','ordering','coin','remaining','plan']
    base={k:x[k] for k in fields}
    u=x['first']
    # Integrate the four independent truth cases and both policies on the same draw.
    gain=0
    for z,p in enumerate(x['joint']):
        bits=divmod(z,2)
        action=bits[u]*HI+bits[1-u]*(GRID-HI)
        bound=HI if bits[u] else LO
        paid=bits[u]*bound+bits[1-u]*(GRID-bound)
        gain+=p*10.5*(paid-action)/GRID
    if not x['plan']:gain=None
    enabled=mode=='guard' and gain is not None and gain>.4 and spent<16
    choice=1+u if enabled else 0
    return dict(version='paired-reference-path.v1',mode=mode,index=i,base=base,first=u,gross=gain,price=.4,
        remaining=16-spent,candidates=x['candidates'],choice=choice,
        probabilities=[int(j==choice) for j in range(len(x['candidates']))],
        id=x['id'],tenantId=x['tenantId'],at=x['at'],previous=prev,ordered=x['ordered'],enable=enabled,
        selected='inspect:'+x['ordered'][0] if enabled else 'none',
        budget=dict(actions=1,reads=int(enabled),maxCredits=2.6,modelTokens=0))

def evaluate(c,t,mode,ids,protocol,digest,original):
    assert t['protocol']==protocol and t['inputs']==digest and t['key']==c['key']
    series=t['cfg']['series']
    assert series and series not in ids and len(t['windows'])==96
    ids.add(series)
    assert t['node'].startswith(('v22.','v24.'))
    check(t['cfg'],dict(tenantId='paired',mode=mode,series=series,firstAt=10000))
    last=dict(spent=0,rank=0,mass=UNIFORM)
    prev=None
    hits=later=spent=redirects=rescues=0
    meter=dict(user=0,system=0,wall=0.)
    costs=[]
    for i,w in enumerate(t['windows']):
        a=json.loads(w['receipt'])
        check(a,plan(last,i,c,mode,series,prev,spent))
        assert w['binding']==native_hash(w)
        r,y,hit,_,cost=old.native(w,i,a,c,ids)
        assert cost<=2.6+1e-12
        costs.append(cost)
        chosen=old.S.index(r['decision']['chosenModel'])
        z=r['information'].get('observation')
        extra=z['qualifies'] if z else None
        fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],chosen=chosen,
                  hit=bool(hit),query=r['information']['decision']['id'],inspection=z['operationId'] if z else None,
                  inspected=extra,observedAt=r['observation']['at'])
        u=a['first']
        ref=u^int(c['draws'][i][1]>=HI)
        source='action' if ref==chosen else 'inspection'
        if ref!=chosen:
            assert ref==u and extra is False and LO<=c['draws'][i][1]<HI
            redirects+=1
        label=bool(hit) if ref==chosen else extra
        assert label==y[old.S[ref]] and int(label)<=hit
        assert original['path'][i][:4]==[0,u,ref,int(label)]
        spent+=int(z is not None)
        last=step(last['mass'],'free',i,c,a['base'],ref,int(label),None,last)
        result=w['result']
        check(result['fact'],fact)
        check(result['state'],dict(reference=ref,label=label,source=source,baseline=last,spent=spent))
        assert set(result)=={'fact','state','anchor'}
        prev=old.sha(js([prev,result['fact'],result['state']]).encode())
        assert result['anchor']==prev
        m=w['meter']
        assert m.keys()==meter.keys() and all(type(v) in (float,int) and isfinite(v) and v>=meter[k] for k,v in m.items())
        meter=m
        if i>=32:
            hits+=hit
            rescues+=hit-int(label)
            if i%4:
                assert ref==chosen
                later+=hit
    assert later==original['later'] and hits-original['hits']==rescues and spent<=16
    logical=(105*hits-64*22-4*spent)/10
    check(logical,10*hits-fsum(costs[32:]))
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    charge=.001*cpu+.0001*wall
    assert cpu<=90000 and wall<=180000 and fsum(costs)+charge<=320
    return dict(hits=hits,later=later,reads=spent,redirects=redirects,rescues=rescues,
                logical=logical,net=logical-charge,cpuMs=cpu,wallMs=wall,credits=fsum(costs)+charge)

def grade():
    data,spec,digest=load()
    assert {p.name for p in (HERE/'path-traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in MODES}
    seen=set()
    rows=[]
    original=read('scores')
    for c,row in zip(data['cases'],original['series'],strict=True):
        assert c['key']==row['key']
        s={}
        for m in MODES:
            with gzip.open(HERE/'path-traces'/f"{c['key']}-{m}.json.gz") as stream:t=json.load(stream)
            s[m]=evaluate(c,t,m,seen,data['protocol'],digest,row['scores']['free'])
        rows.append(dict(key=c['key'],source=row['source'],**s))
    def summary(rows):
        out={m:{k:fsum(r[m][k] for r in rows) for k in rows[0][m]} for m in MODES}
        return dict(**out,delta={k:out['guard'][k]-out['free'][k] for k in ['net','logical','later','hits']})
    return dict(exploratory=True,pooled=summary(rows),series=rows,
                sources={str(i):summary([r for r in rows if r['source']==i]) for i in data['eligible']})

if __name__=='__main__':
    result=grade()
    print(result['pooled'])
    print({i:d['delta'] for i,d in result['sources'].items()})
    verify('path-score',result)
