"""Native artifacts, original probabilities, actual observations and stored
forecasts only. No agent-reported utility enters the final score."""
from math import log,fsum,isfinite
import json,sys,gzip
from reference import HERE,check,native_hash,js,old,load
from oracle import decision,step,UNIFORM

def trace(key,mode):
    with gzip.open(HERE/'traces'/f'{key}-{mode}.json.gz') as stream:return json.load(stream)

def evaluate(c,t,mode,ids,protocol,digest):
    assert t['protocol']==protocol and t['inputs']==digest and t['key']==c['key']
    series=t['cfg']['series']
    assert series and series not in ids and len(t['windows'])==96
    ids.add(series)
    assert t['node'].startswith(('v22.','v24.'))
    check(t['cfg'],dict(tenantId='paired',mode=mode,series=series,firstAt=10000))
    last=dict(spent=0,rank=0,mass=UNIFORM)
    prev=None
    path=[]
    costs=[]
    loss=[]
    brier=[]
    meter=dict(user=0,system=0,wall=0.)
    for i,w in enumerate(t['windows']):
        a=json.loads(w['receipt'])
        check(a,decision(last['mass'],i,c,mode,series,prev,last))
        assert w['binding']==native_hash(w)
        r,y,hit,rescue,cost=old.native(w,i,a,c,ids)
        assert cost<=2.6+1e-12
        costs.append(cost)
        chosen=old.S.index(r['decision']['chosenModel'])
        z=r['information'].get('observation')
        extra=z['qualifies'] if z else None
        fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],chosen=chosen,
                  hit=bool(hit),query=r['information']['decision']['id'],inspection=z['operationId'] if z else None,
                  inspected=extra,observedAt=r['observation']['at'])
        last=step(last['mass'],mode,i,c,a,chosen,hit,extra,last)
        result=w['result']
        check(result['fact'],fact)
        check(result['state'],last)
        assert set(result)=={'fact','state','anchor'}
        prev=old.sha(js([prev,result['fact'],result['state']]).encode())
        assert result['anchor']==prev
        m=w['meter']
        assert m.keys()==meter.keys() and all(type(v) in (float,int) and isfinite(v) and v>=meter[k] for k,v in m.items())
        meter=m
        path.append([a['choice'],a['first'],chosen,hit,rescue])
        if i>=32:
            pair=a['joint']
            loss.append(-log(pair[2*int(y['s0'])+int(y['s1'])]))
            brier.append(fsum((pair[3]+pair[2-k]-int(y[role]))**2 for k,role in enumerate(old.S))/2)
    assert last['spent']<=16
    hits=sum(r[3] for r in path[32:])
    later=sum(r[3] for i,r in enumerate(path) if i>=32 and i%4)
    logical=(105*hits-64*22-4*last['spent'])/10
    check(logical,10*hits-fsum(costs[32:]))
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    charge=.001*cpu+.0001*wall
    assert cpu<=90000 and wall<=180000 and fsum(costs)+charge<=320
    return dict(hits=hits,later=later,immediate=hits-later,reads=last['spent'],logical=logical,net=logical-charge,
        cpuMs=cpu,wallMs=wall,credits=fsum(costs)+charge,jointLogLoss=fsum(loss)/64,brier=fsum(brier)/64,path=path)

def aggregate(series,arms):
    out={}
    for mode in arms:
        group=[x['scores'][mode] for x in series]
        d={k:fsum(x[k] for x in group) for k in ['hits','later','immediate','reads','logical','net']}
        d.update({k:fsum(x[k] for x in group)/len(group) for k in ['jointLogLoss','brier']})
        out[mode]=d
    return out

def grade():
    data,spec,digest=load()
    arms=spec['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in arms}
    seen=set()
    series=[]
    for c in data['cases']:
        meta=next(x for x in spec['cases'] if x['key']==c['key'])
        scores={}
        for m in arms:
            scores[m]=evaluate(c,trace(c['key'],m),m,seen,data['protocol'],digest)
            assert scores[m]['path'][:32]==scores['active']['path'][:32]
        assert scores['reset']['path']==scores['static']['path']
        series.append(dict(key=c['key'],source=meta['source'],order=meta['order'],repeat=meta['repeat'],scores=scores))
    sources={str(i):aggregate([r for r in series if r['source']==i],arms) for i in data['eligible']}
    assert len(series)==4*len(sources)>0
    return dict(protocol=data['protocol'],inputs=digest,pooled=aggregate(series,arms),sources=sources,series=series)

def verify(name,result):
    dest=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with dest.open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(dest.read_bytes()),result)

if __name__=='__main__':
    result=grade()
    for k,v in result['pooled'].items():print(k,v)
    verify('scores',result)
