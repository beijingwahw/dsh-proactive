"""Exploratory native comparison. Rebuild every choice, before/after reserve,
and native verdict. The unselected outcomes are used only for scoring."""
import json,gzip,re,hashlib
from math import fsum
from grade import HERE,read,emit,previous,plan,base,old,check,js,sha,start,compare_task,native_hash,HI,LO,GRID

def evaluate(t,mode,k,inputs,cfg,digest,ids):
    cases=inputs['cases'][k::4]
    tape=cfg['tapes'][k]
    n=len(cases)
    c=t['cfg']
    assert t['protocol']==inputs['protocol'] and t['inputs']==digest and t['panel']==k and len(t['days'])==96
    assert t['node'].startswith(('v24.','v22.'))
    check(c,dict(coinCommitment=sha(tape),tenantId='paired',series=c['series'],firstAt=10000,
                 mode=mode,streams=[x['key'] for x in cases]))
    assert re.fullmatch('[a-f0-9-]{36}',c['series']) and c['series'] not in ids
    ids.add(c['series'])
    states=start(n)
    prev=None
    design=True
    cap=105 if mode=="design-safe" else 0
    floor=delta=0
    selected=[]
    head=sha(['inspection-safe-experiment.v1',c,base.prior])
    upper=0
    seq=0
    def push(kind,**fields):
        nonlocal head,seq
        seq+=1
        head=sha([head,seq,js(dict(kind=kind,**fields))])
    cost=[0.]*n
    time=dict(user=0,system=0,wall=0.)
    reads=hits=last=paid=lateReads=rescued=early=extra=0
    direct=0
    joint=brier=0.
    collectHits=0
    path=[]
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=plan(states,mode,i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i])
        del wanted['lottery']
        decision=None
        if i>=48:
            a,b=wanted['retain'],wanted['mask']
            need=0 if a==b else 105*int(b is not None)+4*(int(a is not None)-int(b is not None))
            j=a if floor+cap>=need else b
            law=[int(t==j) for t in [None,*range(n)]]
            decision=dict(index=i,first=[q['first'] for q in wanted['reference']],baseline=b,proposed=a,
                          before=floor,reserved=need if j==a else 0,selected=j,probabilities=law)
            wanted.update(selected=j,probabilities=law)
            selected.append(j)
        wanted.update(version='inspection-safe.v1',decision=decision)
        check(p,wanted)
        assert p['probabilities']==wanted['probabilities'] and sum(p['probabilities'])==1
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
            if design and probe and draw>=HI:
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
            if i>=48:
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=72:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                # Evaluate the forecast used by the selected pricing policy, before dispatch.
                useRef=p['selected']==p['mask']
                q=p['reference' if useRef else 'quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        states=previous.learn(states,mode,i,samples)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        account=None
        if i>=48:
            j,b=p['selected'],p['mask']
            def possible(t):
                return t is not None and not samples[t]['hit'] and LO<=facts[t]['draw']<HI
            saved=possible(j) and facts[j]['hit']
            fee=4*(int(j is not None)-int(b is not None))
            change=105*(int(saved)-int(possible(b)))-fee if j!=b else 0
            floor+=change
            # Only after confirming the permitted decision and its evidence:
            # compare the realized reference policy on the fixed task.
            potential=possible(b) and cases[b]['values'][i][1-p['reference'][b]['first']]<=1000
            delta+=105*(int(saved)-int(potential))-fee
            assert -cap<=floor<=delta
            account=dict(cursor=i+1,delta=change,floor=floor)
        check(state,dict(cursor=i+1,reads=reads,samples=samples,account=account,weights=sha([s['allocation'] for s in states]),
                         directWeights=sha([s['direct'] for s in states])))
        prev=sha([key,facts,state])
        push('commit',state=state)
        check(day['status'],dict(head=head,cursor=i+1,spent=reads,pending=None,bound=[],verified=[]))
        charge=base.meter(day['meter'],time)
        time=day['meter']
        path.append([p['selected'],[x['chosen'] for x in facts],[x['hit'] for x in facts]])
        if i>=48:
            paid+=read
            if i>=72:lateReads+=read
    assert hits==direct+rescued and reads<=64 and max(cost)+charge<=320
    assert time['system']+time['user']<=90000000 and time['wall']<=180000
    logical=(105*hits-22*48*n-4*paid)/10
    return dict(gain=delta/10,lower=floor/10,hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*24*n-4*lateReads)/10,
        net=logical-charge,cost=sum(cost)+charge,jointBrier=joint/(48*n),rescueBrier=brier/(48*n),
        upperLabels=upper,collectHits=collectHits,combined=logical+10.5*collectHits-2.2*16*n-0.4*(reads-paid),
        wallMs=time['wall'],cpuMs=(time['system']+time['user'])/1000),path,selected


def score():
    directory=HERE/'guarded'/'traces'
    inputs,cfg=read('inputs'),read('protocol')
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    shared=read('scores')['panels']
    limits=read('limit')
    ids=set()
    panels=[]
    for k in range(4):
        runs={}
        paths={}
        for m in ('design-safe','design-direct'):
            with gzip.open(directory/f'{k}-{m}.json.gz') as f:t=json.load(f)
            runs[m],paths[m],selected=evaluate(t,m,k,inputs,cfg,digest,ids)
            row=next(x for x in limits if x['panel']==k and x['allowance']==(105 if m=='design-safe' else 0))
            assert selected==[x['receipt']['selected'] for x in row['events']]
        assert paths['design-safe'][:48]==paths['design-direct'][:48]
        x,y=runs.values()
        assert y['hits']==shared[k]['design-mask']['hits'] and x['logical']-y['logical']==x['gain']
        assert y['gain']==0 and x['testReads']==y['testReads']
        panels.append(runs)
    summary={m:{key:round(fsum(row[m][key] for row in panels),8) for key in
             ['hits','last','testReads','logical','net','cpuMs','wallMs','collectHits']} for m in panels[0]}
    x,y=summary.values()
    assert x['logical']-y['logical']==read('loss')['159']['105']['delta']
    out=dict(exploratory=True,promote=False,summary=summary,panels=panels,logical=x['logical']-y['logical'],
             metered=round(x['net']-y['net'],8))
    print(summary,out['logical'],out['metered'])
    return out

if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    emit('safe',score())
