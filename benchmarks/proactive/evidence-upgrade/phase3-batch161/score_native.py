"""Independent verification of B161 native file evidence and every joint proposal."""
import gzip,json,re,sys,hashlib
from math import fsum
from joint_oracle import HERE,base,check,sha,start,plan,learn,HI,LO,GRID
from grade import old,compare_task,native_hash,js

def read(name):
    return json.loads((HERE/(name+'.json')).read_bytes())

def trace(k,m):
    with gzip.open(HERE/'traces'/f'{k}-{m}.json.gz') as f:return json.load(f)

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
    head=sha(['joint-experiment.v1',c,base.prior])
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
    decisions=[]
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=plan(states,mode,i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i])
        check(p,wanted)
        assert p['readProbabilities']==wanted['readProbabilities'] and sum(p['readProbabilities'])==1
        if i>=48:
            assert p['joint']['probabilities']==wanted['joint']['probabilities']
            assert len(p['joint']['candidates'])==(n+1)*2**n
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
            if i>=48:
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=72:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                q=p['quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        states=learn(states,mode,i,samples)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(cursor=i+1,reads=reads,samples=samples,weights=sha([s['allocation'] for s in states]),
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
            jointPlan=p['joint']
            decisions.append(dict(actions=jointPlan['candidates'][jointPlan['chosen']]['actions'],
                hits=[f['hit'] for f in facts],base=[v['hit'] for v in samples]))
    assert hits==direct+rescued and reads<=64 and max(cost)+charge<=320
    assert time['system']+time['user']<=90000000 and time['wall']<=180000
    logical=(105*hits-22*48*n-4*paid)/10
    return dict(hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*24*n-4*lateReads)/10,
        net=logical-charge,cost=sum(cost)+charge,jointBrier=joint/(48*n),rescueBrier=brier/(48*n),
        upperLabels=upper,collectHits=collectHits,combined=logical+10.5*collectHits-2.2*16*n-0.4*(reads-paid),
        wallMs=time['wall'],cpuMs=(time['system']+time['user'])/1000),path,decisions

def emit(name,v):
    p=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(v,f,ensure_ascii=False,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),v)


def score():
    cfg,inputs = read('protocol'),read('inputs')
    parent = HERE.parent/'phase3-batch160'
    original = json.loads((parent/'inputs.json').read_bytes())
    digest = hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    protocol = hashlib.sha256((HERE/'protocol.json').read_bytes()).hexdigest()
    assert protocol == (HERE/'protocol.sha256').read_text().strip()
    assert cfg['parent']==original['protocol'] and cfg['exploratory'] is True
    assert cfg['tapes']==json.loads((parent/'protocol.json').read_bytes())['tapes']
    modes = cfg['arms']
    assert modes==['joint','myopic','single','blind','hold']
    assert inputs==dict(original,protocol=protocol,arms=modes)
    assert read('prior')==base.prior
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        f'{k}-{m}.json.gz' for k in range(4) for m in modes}
    ids,panels,decisions = set(),[],[]
    for k in range(4):
        metrics,paths,actions = {},{},{}
        for m in modes:
            metrics[m],paths[m],actions[m] = evaluate(trace(k,m),m,k,inputs,cfg,digest,ids)
            assert paths[m][:48]==paths['joint'][:48]
        panels.append(metrics)
        decisions.append(actions)
    totals = {m:{key:round(fsum(row[m][key] for row in panels)/(4 if key.endswith('Brier') else 1),8)
                  for key in panels[0][m]} for m in modes}
    for m,x in totals.items():
        print(m,x['base'],x['rescues'],x['hits'],x['last'],x['logical'],round(x['net'],2))
    emit('native',dict(panels=panels,pooled=totals,decisions=decisions,exploratory=True,deploy=False))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    score()

