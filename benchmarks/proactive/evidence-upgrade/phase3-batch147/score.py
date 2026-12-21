"""Validate the original forecasts and native operations for both active and
free. Other policies replay on the same revisions and action tapes."""
import json,gzip,sys
from math import fsum,isfinite,log
from reference import HERE,old,load,check,admission,initialize,move,observe,offer,symbol,H,expected

def trace(key,mode):
    with gzip.open(HERE/'traces'/f'{key}-{mode}.json.gz') as fp:return json.load(fp)

def evidence(c,i,role,link):
    v=c['values'][i][role]
    return dict(**link,role=role,value=v,digest=old.sha(old.content(1,v)))

def evaluate(mode,c,t=None,digest=None,seen=None):
    if t is not None:
        assert t['inputs']==digest and t['protocol']==old.sha((HERE/'protocol.json').read_bytes())
        assert t['key']==c['key'] and t['node'].startswith(('v22.','v24.')) and len(t['windows'])==96
        series=t['cfg']['series']
        assert series and series not in seen
        seen.add(series)
        check(t['cfg'],dict(tenantId='paired',series=series,mode=mode,firstAt=10000))
    else:series='offline'
    mass=initialize(mode)
    meter=dict(user=0,system=0,wall=0.)
    train=0.
    rank=spent=0
    binary=mode=='binary'
    path=[]
    correct=[]
    losses=[]
    probabilities=[]
    offers=[]
    for i,pair in enumerate(c['values']):
        if i<32:rank=c['swaps'][i]
        a=admission(i,mode,mass,rank,series,spent)
        if t is not None:
            w=t['windows'][i]
            saved=json.loads(w['receipt'])
            check(saved,a)
            a=saved
            r,truth,hit,_,cost=old.native(w,i,a,c,seen)
            selected=old.S.index(r['decision']['chosenModel'])
            link=dict(tenantId='paired',taskId=a['id'],operationId=r['operationId'],
                decisionId=r['decision']['id'],at=r['observation']['at'])
            m=w['meter']
            assert m.keys()==meter.keys() and all(type(m[k]) in (float,int) and isfinite(m[k]) and m[k]>=meter[k] for k in m)
            meter=m
            if i<32:train+=cost
        else:
            selected=rank^int(c['draws'][i][1]>=old.HI)
            hit=int(0<=pair[selected]<=1000)
        path.append([rank,selected,hit])
        if i>=32:
            y=[int(0<=v<=1000) for v in pair]
            # Score the archived forecast when there is a native receipt.
            losses.append(-log(a['joint'][2*y[0]+y[1]]))
            correct.append(hit)
            probabilities.append(expected(y,rank))
        flip=c['flips'][i] if mode=='shuffle' else 0
        role=selected^flip
        locked=mode in ('static','reset') or mode=='frozen' and i>=32
        if not locked:
            _,mass[role]=observe(mass[role],symbol(pair[selected],binary),binary)
        q=None
        if i in range(31,92,4) and not(mode=='frozen' and i>=32):
            q=offer(mass,mode,1-role,16-spent,flip)
            if t is not None:
                check(w['result']['offer'],dict(**link,quote=q))
                q=w['result']['offer']['quote']
            if q['read']:
                y=symbol(pair[1-selected],binary)
                _,mass[1-role]=observe(mass[1-role],y,binary)
                rank=q['branches'][y]['rank']
                spent+=1
            else:rank=q['rank']
            offers.append(dict(index=i,read=q['read'],net=q['net'],rank=rank))
        if mode in ('reset','static'):
            mass=initialize(mode)
            rank=0
        elif not locked:
            mass=list(map(move,mass))
        if t is not None:
            check(w['result'],dict(fact=evidence(c,i,selected,link),
                offer=None if q is None else dict(**link,quote=q),
                disclosure=evidence(c,i,1-selected,link) if q and q['read'] else None,
                state=dict(cursor=i+1,spent=spent,rank=0 if i<31 else rank,mass=mass)))
    hits=sum(correct)
    logical=(105*hits-22*64-4*spent)/10
    assert spent<=16 and len(path)==96
    metered=None
    if t is not None:
        cpu=(meter['user']+meter['system'])/1000
        wall=meter['wall']
        extra=cpu*.001+wall*.0001
        credits=train+10*hits-logical+extra
        assert 0<=credits<=320 and cpu<=90000 and wall<=180000
        metered=dict(cpuMs=cpu,wallMs=wall,allCredits=credits,net=logical-extra)
    return dict(hits=hits,conditionalHits=fsum(probabilities),logicalNet=logical,reads=spent,
        jointLogLoss=fsum(losses)/64,metered=metered,path=path,offers=offers)

def aggregate(rows,arms):
    result={}
    for mode in arms:
        group=[x['scores'][mode] for x in rows]
        row={k:fsum(x[k] for x in group) for k in ['hits','logicalNet','reads','conditionalHits']}
        row['jointLogLoss']=fsum(x['jointLogLoss'] for x in group)/len(group)
        row['net']=fsum(x['metered']['net'] for x in group) if mode in ('full','free') else None
        result[mode]=row
    return result

def grade():
    data,spec,digest=load()
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in ('full','free')}
    seen=set()
    rows=[]
    for c in data['cases']:
        meta=next(x for x in spec['cases'] if x['key']==c['key'])
        out={}
        for mode in spec['arms']:
            t=trace(c['key'],mode) if mode in ('full','free') else None
            out[mode]=evaluate(mode,c,t,digest,seen)
            assert out[mode]['path'][:32]==out['full']['path'][:32]
        assert out['reset']['path']==out['static']['path']
        assert [x['read'] for x in out['fixed']['offers']]==[True]*16
        rows.append(dict(key=c['key'],source=meta['source'],order=meta['order'],repeat=meta['repeat'],scores=out))
    arms=spec['arms']
    sources={str(i):aggregate([r for r in rows if r['source']==i],arms) for i in data['eligible']}
    assert len(rows)==4*len(sources)
    pooled=aggregate(rows,arms)
    return dict(protocol=data['protocol'],inputs=digest,pooled=pooled,sources=sources,series=rows)

def verify(name,result):
    path=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with path.open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(json.loads(path.read_bytes()),result)

if __name__=='__main__':
    result=grade()
    for k,v in result['pooled'].items():print(k,v)
    verify('scores',result)
