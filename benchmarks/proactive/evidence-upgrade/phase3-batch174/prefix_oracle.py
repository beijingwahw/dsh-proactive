import json,re
from excursion_oracle import Reference,PRIOR
from window_oracle import base,check,sha,HI,LO,GRID,old,compare_task,native_hash,js

def evaluate(t,mode,k,inputs,cfg,digest,ids):
    cases=inputs['cases'][k::4]
    tape=cfg['tapes'][k]
    n=len(cases)
    c=t['cfg']
    assert t['protocol']==inputs['protocol'] and t['inputs']==digest and t['panel']==k and len(t['days'])==64
    assert t['node'].startswith(('v24.','v22.'))
    check(c,dict(protocol=inputs['protocol'],coinCommitment=sha(tape),tenantId='paired',series=c['series'],firstAt=10000,
                 mode=mode,streams=[x['key'] for x in cases]))
    assert re.fullmatch('[a-f0-9-]{36}',c['series']) and c['series'] not in ids
    ids.add(c['series'])
    ref=Reference(n,mode)
    prev=None
    head=sha(['excursion-experiment.v1',c,PRIOR])
    upper=0
    seq=0
    def push(kind,**fields):
        nonlocal head,seq
        seq+=1
        head=sha([head,seq,js(dict(kind=kind,**fields))])
    cost=[0.]*n
    time=dict(user=0,system=0,wall=0.)
    reads=hits=last=paid=lateReads=rescued=early=extra=0
    streams=[dict(hits=0,reads=0,late=0,logical=0) for _ in cases]
    switched=waits=0
    direct=0
    joint=brier=0.
    collectHits=0
    path=[]
    decisions=[]
    used=False
    integrated=0.
    early_reads=0
    full_hits=0
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=ref.plan(i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i],used)
        check(p,wanted)
        assert p['readProbabilities']==wanted['readProbabilities'] and sum(p['readProbabilities'])==1
        key=sha([c,p,prev])
        assert batch.keys()=={'key','plan','tasks','previous'} and batch['key']==key and batch['previous']==prev
        push('plan',batch=batch)
        samples=[]
        facts=[]
        assert len(day['windows'])==len(batch['tasks'])==n
        for j,(case,task,w) in enumerate(zip(cases,batch['tasks'],day['windows'],strict=True)):
            compare_task(task,c,j,i,key,wanted)
            assert w['receipt']==js(task) and w['binding']==native_hash(w)
            r,truth,hit,lift,work=old.native(w,i,task,case,ids)
            assert work<=2.6+1e-12
            cost[j]+=work
            full_hits+=hit
            ops={x['id']:x['attempts'][0]['id'] for x in w['saved']['operations']['records']}
            probe=r['information'].get('observation')
            op=probe['operationId'] if probe else None
            draw=case['draws'][i][1]
            chosen=old.S.index(r['decision']['chosenModel'])
            fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],attempt=ops[r['operationId']],
                chosen=chosen,hit=bool(hit),query=r['information']['decision']['id'],inspection=op,probeAttempt=ops.get(op),
                inspected=probe['qualifies'] if probe else None,observedAt=r['observation']['at'],draw=draw)
            check(w['fact'],fact)
            facts.append(w['fact'])
            push('bind',j=j,key=w['binding'])
            push('fact',j=j,fact=w['fact'])
            first=p['quotes'][j]['first']
            role=first^int(draw>=HI)
            if role!=chosen:assert probe and not probe['qualifies'] and LO<=draw<HI
            reference=bool(hit) if role==chosen else False
            assert reference==truth[old.S[role]] and lift==hit-reference
            disclosed=bool(hit) if role!=chosen else None
            if probe and draw>=HI:
                assert role==chosen and role!=first and truth[old.S[first]]==probe['qualifies']
                disclosed=probe['qualifies']
                if 32<=i<48:upper+=1
            samples.append(dict(role=role,hit=reference,disclosed=disclosed))
            base.meter(w['meter'],time)
            time=w['meter']
            if 32<=i<48:
                collectHits+=hit
                early+=lift
                extra+=int(disclosed is not None)
        truth=[2*int(x['values'][i][0]<=1000)+int(x['values'][i][1]<=1000) for x in cases]
        ref.learn(i,samples,p,facts,truth)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(cursor=i+1,reads=reads,spent=used,samples=samples,weights=ref.signature,directWeights=ref.direct,interval=ref.bounds,evidence=ref.evidence))
        prev=sha([key,facts,state])
        push('commit',state=state)
        check(day['status'],dict(head=head,cursor=i+1,spent=reads,pending=None,bound=[],verified=[]))
        charge=base.meter(day['meter'],time)
        time=day['meter']
    assert reads==16 and max(cost)+charge<320
    return t['days']
