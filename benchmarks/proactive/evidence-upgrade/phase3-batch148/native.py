"""Score extra native runs separately. This study was designed after B148.
Rebuild pre-action branch forecasts without labelling an unobserved file.
"""
from math import log,fsum,isfinite
import gzip,json
from reference import HERE,old,b,check,js,native_hash,MODEL,load,read
from score import trace,verify

def grade_one(c,full,t,mode,seen,digest,protocol):
    assert t['protocol']==protocol and t['inputs']==digest and t['key']==c['key']
    assert t['node'].startswith(('v22.','v24.')) and len(t['windows'])==96
    series=t['cfg']['series']
    assert series and series not in seen
    seen.add(series)
    check(t['cfg'],dict(tenantId='paired',series=series,mode=mode,firstAt=10000))
    previous=None
    pending=None
    skip=None
    states=[]
    reads=reservations=skipped=0
    y=[]
    train=[]
    losses=[]
    costs=[]
    meter=dict(user=0,system=0,wall=0.)
    for i,(w,original) in enumerate(zip(t['windows'],full['windows'],strict=True)):
        a=json.loads(w['receipt'])
        base=json.loads(original['receipt'])
        # Conditional forecasts are propagated on every branch. Only use
        # execution-only forecasts for scoring when the symbol is unknown.
        hypotheses=[base['forecasts']] if pending is None else [
            dict(write=list(map(b.mean,m)),skip=list(map(b.mean,skip))) for m in states]
        forecasts=hypotheses[0]['write' if pending is None else 'skip']
        check(a,dict(rank=base['rank'],index=i,source=pending,hypotheses=hypotheses,
            version='paired-paced.v1',tenantId='paired',id=series+'-'+str(i),at=base['at'],model=MODEL,
            mode=mode,previous=previous,forecasts=forecasts,enable=False,selected='none',ordered=base['ordered'],
            order=base['draw'] or 0,coin=base['observationDraw'],
            budget=dict(maxCredits=2.6,actions=1,modelTokens=0,readCap=1,reservations=16-reservations,reads=16-reads)))
        assert w['binding']==native_hash(w)
        r,truth,hit,_,cost=old.native(w,i,a,c,seen)
        role=old.S.index(r['decision']['chosenModel'])
        step=dict(index=i,role=role,decision=r['decision']['id'],operation=r['operationId'],
                  value=c['values'][i][role],coin=a['coin'])
        check(w['fact'],step)
        assert json.loads(original['intent'])['fact']['role']==role
        if i>=32:
            y.append(hit)
            losses.append(-fsum(log(p if truth[k] else 1-p) for p,k in zip(a['forecasts'],old.S)))
        else:train.append(cost)
        request=resolved=released=None
        if pending:
            def update(pair):
                x=pair[:]
                _,x[role]=b.observe(x[role],b.symbol(step['value'],False),False)
                return list(map(b.move,x))
            states=list(map(update,states))
            skip=update(skip)
            if i==pending['index']+3 and pending['index']!=91 and any(
                    t['windows'][j]['fact']['role']==pending['role'] for j in range(i-2,i+1)):
                request=resolved=pending
                pending=None
            elif i==pending['index']+4:
                released=pending
                pending=None
                skipped+=1
                assert not json.loads(original['intent'])['feedback']['verdict']['accept']
        q=json.loads(original['intent'])['feedback']['quote']
        deferred=False
        if q and q['read']:
            assert request is None and pending is None
            reservations+=1
            source=dict(index=i,decision=step['decision'],operation=step['operation'],role=1-role)
            if mode=='paced' and all(x['rank']==q['preferred'] for x in q['branches']):
                pending=source
                deferred=True
                # Before disclosure only the selected role changed. At the
                # boundary restore both pre-propagation execution posteriors.
                prev=full['windows'][i-1]['result']['state']
                v=json.loads(original['intent'])['feedback']['verdict']
                before=(prev['trial']['skip'] if v and not v['accept'] else prev['mass'])[:]
                _,before[role]=b.observe(before[role],b.symbol(step['value'],False),False)
                skip=list(map(b.move,before))
                states=[]
                for symbol in range(4):
                    alt=before[:]
                    _,alt[1-role]=b.observe(alt[1-role],symbol,False)
                    states.append(list(map(b.move,alt)))
            else:request=source
        if request:
            reads+=1
            j=request['index']
            why=dict(offer=None if resolved else q,reason='support' if resolved else 'immediate')
            check(json.loads(w['request']),dict(source=request,why=why,binding=t['windows'][j]['binding'],
                                             now=w['binding'],price=.4))
            value=c['values'][j][request['role']]
            check(w['disclosure'],dict(**request,value=value,digest=old.sha(old.content(1,value))))
        else:assert w['disclosure'] is w['request'] is None
        check(w['result'],dict(index=i,quote=q,deferred=deferred,skipped=released,resolved=resolved,
            reads=reads,released=skipped,reservations=reservations,state=None if pending else original['result']['state']))
        previous=old.sha(js([previous,w['binding'],w['fact'],w['request'],w['disclosure'],w['result']]).encode())
        assert previous==w['anchor']
        m=w['meter']
        assert m.keys()==meter.keys() and all(type(m[k]) in (int,float) and isfinite(m[k]) and m[k]>=meter[k] for k in m)
        meter=m
        costs.append(cost+.4*int(request is not None))
        assert costs[-1]<=2.6+1e-10
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    extra=cpu*.001+wall*.0001
    assert pending is None and reads+skipped==reservations<=16
    assert cpu<=90000 and wall<=180000 and fsum(costs)+extra<=320
    logical=10*sum(y)-fsum(costs)+fsum(train)
    check(logical,(105*sum(y)-22*64-4*reads)/10)
    return dict(hits=sum(y),reads=reads,logical=logical,cpuMs=cpu,wallMs=wall,net=logical-extra,
                credits=fsum(costs)+extra,peak=max(costs),jointLogLoss=fsum(losses)/64)

def grade():
    data,_,digest=load()
    rows=[]
    seen=set()
    modes=['eager','paced']
    assert {x.name for x in (HERE/'paired').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in modes}
    for c in data['cases']:
        orig=trace(c['key'],'trial')
        row=dict(key=c['key'])
        for mode in modes:
            with gzip.open(HERE/'paired'/(c['key']+'-'+mode+'.json.gz')) as fp:t=json.load(fp)
            row[mode]=grade_one(c,orig,t,mode,seen,digest,data['protocol'])
        assert row['paced']['hits']==row['eager']['hits'] and row['paced']['reads']<=row['eager']['reads']
        rows.append(row)
    pooled={m:{k:fsum(x[m][k] for x in rows) for k in ('hits','reads','logical','cpuMs','wallMs','net')} for m in modes}
    for m in modes:
        pooled[m].update(jointLogLoss=fsum(x[m]['jointLogLoss'] for x in rows)/len(rows),
            peak=max(x[m]['peak'] for x in rows),maxCredits=max(x[m]['credits'] for x in rows))
    check(pooled['paced']['logical'],read('paced-check')['net'])
    check(pooled['eager']['logical'],float(read('scores')['pooled']['trial']['logicalNet']))
    return dict(postHoc=True,promotion=False,pooled=pooled,
        meteredDifference=pooled['paced']['net']-pooled['eager']['net'],series=rows)

if __name__=='__main__':
    result=grade()
    print(result['pooled'],result['meteredDifference'])
    verify('native-score',result)
