"""Reconstruct all native gates, anchors and outcomes. Replayed controls
have no metered CPU or wall-time claim. They never provide an IPS estimate."""
from math import fsum,isfinite,log
from collections import Counter
import gzip,json,sys
from reference import HERE,b,old,check,load,native_hash,js,offer,verdict,admission,update

def trace(key,mode):
    with gzip.open(HERE/'traces'/f'{key}-{mode}.json.gz') as fp:return json.load(fp)

def fact(pair,k):
    return dict(role=k,value=pair[k],digest=old.sha(old.content(1,pair[k])))

def evaluate(mode,c,t=None,digest=None,seen=None,protocol=None):
    if t is not None:
        assert t['inputs']==digest and t['protocol']==protocol and t['key']==c['key']
        assert t['node'].startswith(('v22.','v24.')) and len(t['windows'])==96
        series=t['cfg']['series']
        assert series and series not in seen
        seen.add(series)
        check(t['cfg'],dict(tenantId='paired',series=series,mode=mode,firstAt=10000))
    else:series='offline'
    meter=dict(user=0,system=0,wall=0.)
    train=0.
    mass=b.initialize('free')
    trial=previous=origin=None
    rank=spent=0
    path=[]
    losses=[]
    predictions=[]
    quotes=[]
    results=[]
    for i,pair in enumerate(c['values']):
        if i<32:rank=c['swaps'][i]
        boundary=i in range(31,92,4)
        coin=c['coins'][(i-31)//4] if boundary else 0
        a=admission(i,mode,mass,rank,series,spent,trial,coin,previous)
        if t is not None:
            w=t['windows'][i]
            saved=json.loads(w['receipt'])
            check(saved,a)
            a=saved
            assert w['binding']==native_hash(w)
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
            losses.append(-log(a['joint'][2*y[0]+y[1]]))
            predictions.append((a['expected']-hit)**2)
        flip=c['flips'][i] if mode=='shuffle' else 0
        k=selected^flip
        locked=mode in ('static','reset') or (mode=='frozen' and i>=32)
        # Credit comes from the two forecasts saved at the time of admission,
        # before either posterior has been exposed to this outcome.
        credit=update(trial,k,hit,a['forecasts'])
        y=b.symbol(pair[selected],False)
        if not locked:_,mass[k]=b.observe(mass[k],y,False)
        decision=None
        old_origin=origin
        if trial:
            _,trial['skip'][k]=b.observe(trial['skip'][k],y,False)
            if i==trial['origin']+4:
                decision=verdict(trial,mode)
                results.append(decision)
                if not decision['accept']:mass=trial['skip']
                origin=trial=None
        q=None
        if boundary and not(mode=='frozen' and i>=32):
            q=offer(mass,mode,1-k,coin,16-spent,flip)
        if t is not None:
            saved=json.loads(w['intent'])
            check(saved,dict(source=link,fact=fact(pair,selected),origin=old_origin,
                feedback=dict(credit=credit,verdict=decision,quote=q),receipt=w['binding']))
            q=saved['feedback']['quote']
        disclosure=None
        if q:
            if q['read']:
                assert trial is None and spent<16
                trial=dict(origin=i,role=1-k,support=0,logGain=0.,brierGain=0.,skip=mass[:])
                if t is not None:
                    origin=link
                    disclosure=dict(source=link,**fact(pair,1-selected))
                v=b.symbol(pair[1-selected],False)
                _,mass[1-k]=b.observe(mass[1-k],v,False)
                rank=q['branches'][v]['rank']
                spent+=1
            else:rank=q['preferred']
            quotes.append(dict(i=i,read=q['read'],net=q['net'],rank=rank))
        if mode in ('reset','static'):
            mass=b.initialize('free')
            rank=0
        elif not locked:
            mass=list(map(b.move,mass))
            if trial:trial['skip']=list(map(b.move,trial['skip']))
        if t is not None:
            state=w['result']['state']
            check(state,dict(cursor=i+1,spent=spent,rank=0 if i<31 else rank,mass=mass,trial=trial))
            check(w['result']['disclosure'],disclosure)
            anchor=old.sha(('['+js(previous)+','+w['intent']+','+js(w['result']['disclosure'])+','+js(state)+']').encode())
            assert w['result']['anchor']==anchor
            previous=anchor
    assert trial is None and len(results)==spent<=16
    hits=sum(x[2] for x in path[32:])
    logical=(105*hits-22*64-4*spent)/10
    metered=None
    if t is not None:
        cpu=(meter['user']+meter['system'])/1000
        wall=meter['wall']
        extra=cpu*.001+wall*.0001
        credits=train+10*hits-logical+extra
        assert 0<=credits<=320 and cpu<=90000 and wall<=180000
        metered=dict(cpuMs=cpu,wallMs=wall,allCredits=credits,net=logical-extra)
    return dict(hits=hits,logicalNet=logical,reads=spent,accepted=sum(x['accept'] for x in results),
        jointLogLoss=fsum(losses)/64,brier=fsum(predictions)/64,metered=metered,
        path=path,offers=quotes,verdicts=results)

def aggregate(rows,arms):
    result={}
    for mode in arms:
        group=[x['scores'][mode] for x in rows]
        row={k:fsum(x[k] for x in group) for k in ['hits','logicalNet','reads','accepted']}
        for k in ['jointLogLoss','brier']:row[k]=fsum(x[k] for x in group)/len(group)
        row['net']=fsum(x['metered']['net'] for x in group) if group[0]['metered'] else None
        row['reasons']=dict(Counter(v['reason'] for x in group for v in x['verdicts']))
        result[mode]=row
    return result

def grade():
    data,spec,digest=load()
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in spec['native']}
    seen=set()
    rows=[]
    for c in data['cases']:
        meta=next(x for x in spec['cases'] if x['key']==c['key'])
        out={}
        for mode in spec['arms']:
            t=trace(c['key'],mode) if mode in spec['native'] else None
            out[mode]=evaluate(mode,c,t,digest,seen,data['protocol'])
            assert out[mode]['path'][:32]==out['trial']['path'][:32]
        assert out['reset']['path']==out['static']['path']
        rows.append(dict(key=c['key'],source=meta['source'],order=meta['order'],repeat=meta['repeat'],scores=out))
    arms=spec['arms']
    sources={str(i):aggregate([r for r in rows if r['source']==i],arms) for i in data['eligible']}
    assert len(rows)==4*len(sources)>0
    return dict(protocol=data['protocol'],inputs=digest,pooled=aggregate(rows,arms),sources=sources,series=rows)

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
