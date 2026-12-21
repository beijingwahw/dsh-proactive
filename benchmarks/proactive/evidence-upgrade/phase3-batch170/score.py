"""Independent verification of B170 native file evidence and every joint proposal."""
import gzip,json,re,sys,hashlib
from math import fsum
from urllib.parse import urlsplit
from corpus import HERE,PREV,MODES,materialize,sha as digest_file
from transition_oracle import Reference,PRIOR
from window_oracle import (base,check,sha,HI,LO,GRID,old,
    compare_task,native_hash,js,UTILITY)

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
    check(c,dict(protocol=inputs['protocol'],coinCommitment=sha(tape),tenantId='paired',series=c['series'],firstAt=10000,
                 mode=mode,streams=[x['key'] for x in cases]))
    assert re.fullmatch('[a-f0-9-]{36}',c['series']) and c['series'] not in ids
    ids.add(c['series'])
    ref=Reference(n,mode)
    prev=None
    head=sha(['transition-experiment.v1',c,PRIOR])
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
        if i>=64:
            assert p['window']['probabilities']==wanted['window']['probabilities']
            assert sum(p['window']['probabilities'])==1
            assert not (p['selected'] is not None and used)
            assert p['block']['remaining']==int(not used)
            if i%2==0:
                assert not used
                if p['window']['chosen']!=p['window']['greedy']:
                    switched+=1
                    if p['selected'] is None:waits+=1
            if p['selected'] is not None and not i%2:early_reads+=1
            used=i%2==0 and p['selected'] is not None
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
            if i>=64:
                stream=streams[j]
                stream['hits']+=hit
                stream['reads']+=int(j==p['selected'])
                if i>=80:stream['late']+=hit
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=80:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                integrated+=UTILITY[first+2*int(p['selected']==j)][z]
                q=p['quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        ref.learn(i,samples)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(cursor=i+1,reads=reads,spent=used,samples=samples,weights=ref.signature,directWeights=ref.direct))
        prev=sha([key,facts,state])
        push('commit',state=state)
        check(day['status'],dict(head=head,cursor=i+1,spent=reads,pending=None,bound=[],verified=[]))
        charge=base.meter(day['meter'],time)
        time=day['meter']
        path.append([p['selected'],[x['chosen'] for x in facts],[x['hit'] for x in facts]])
        if i>=64:
            paid+=read
            if i>=80:lateReads+=read
            jointPlan=p['window']
            decisions.append(dict(day=i,selected=p['selected'],actions=jointPlan['candidates'][jointPlan['chosen']]['actions'],
                hits=[f['hit'] for f in facts],base=[v['hit'] for v in samples]))
    assert reads==16+paid and 0<=paid<=16
    assert hits==direct+rescued and reads<=32 and max(cost)+charge<=320
    assert time['system']+time['user']<=90000000 and time['wall']<=180000
    logical=(105*hits-22*32*n-4*paid)/10
    complete=10.5*full_hits-2.2*96*n-.4*reads
    assert abs(complete-(10*full_hits-sum(cost)))<1e-7
    for stream in streams:stream['logical']=(105*stream['hits']-22*32-4*stream['reads'])/10
    assert abs(fsum(r['logical'] for r in streams)-logical)<1e-8
    return dict(changed=switched,changedToWait=waits,first=early_reads,second=paid-early_reads,expired=16-paid,integrated=integrated,
        fullNet=complete-charge,hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*16*n-4*lateReads)/10,
        net=logical-charge,cost=sum(cost)+charge,jointBrier=joint/(32*n),rescueBrier=brier/(32*n),
        upperLabels=upper,collectHits=collectHits,fullLogical=complete,
        wallMs=time['wall'],cpuMs=(time['system']+time['user'])/1000),path,decisions,streams

def emit(name,v):
    p=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(v,f,ensure_ascii=False,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),v)


def score():
    cfg=read('protocol')
    assert digest_file(HERE/'protocol.json')==(HERE/'protocol.sha256').read_text().strip()
    assert cfg['version']=='transition-trial.v1' and cfg['arms']==MODES
    assert cfg['costs']==dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001)
    assert cfg['cap']==dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,
        actionsPerStream=96,inspectionsPerPanel=32,perEvaluationPair=1)
    assert read('prior')==PRIOR and {k:v for k,v in PRIOR.items() if k!='chains'}==base.fit.fit()
    inputs=materialize()
    assert read('inputs')==inputs and len(inputs['eligible'])==7
    assert len(cfg['tapes'])==4 and len(set(map(tuple,cfg['tapes'])))==4
    assert all(len(t)==96 and all(type(x)==int and 0<=x<GRID for x in t) for t in cfg['tapes'])
    assert {p.name for p in (HERE/'traces').iterdir()}=={f'{k}-{m}.json.gz' for k in range(4) for m in MODES}
    ids,panels,bySource=set(),[],[]
    digest=digest_file(HERE/'inputs.json')
    for k in range(4):
        metrics,paths,streams={},{},{}
        for m in MODES:
            metrics[m],paths[m],_,streams[m]=evaluate(trace(k,m),m,k,inputs,cfg,digest,ids)
            assert paths[m][:64]==paths['temporal'][:64]
            assert metrics[m]['first']+metrics[m]['second']+metrics[m]['expired']==16
        assert paths['static']==paths['reset'] and metrics['never']['testReads']==0
        panels.append(metrics)
        bySource.append(streams)
        print('Scored panel',k,flush=True)
    totals={m:{key:round(fsum(row[m][key] for row in panels)/(4 if key.endswith('Brier') else 1),10)
                for key in panels[0][m]} for m in MODES}
    fields=['logical','net','late','integrated']
    diff={m:{k:round(totals['temporal'][k]-totals[m][k],10)
            for k in fields+['hits','jointBrier','rescueBrier','fullNet']} for m in MODES[1:]}
    paired=[round(r['temporal']['logical']-r['iid']['logical'],8) for r in panels]
    source=[round(fsum(p['temporal'][j]['logical']-p['iid'][j]['logical'] for p in bySource),8) for j in range(7)]
    assert abs(fsum(source)-diff['iid']['logical'])<1e-7
    gates={m+'.'+k:diff[m][k]>1e-9 for m in MODES[1:] for k in fields}
    gates.update({k:diff['iid'][k]<-1e-9 for k in ['jointBrier','rescueBrier']})
    gates['bothTimings']=min(totals['temporal']['first'],totals['temporal']['second'])>0
    gates['panels']=sum(x>1e-9 for x in paired)>=3
    for m,r in totals.items():
        print(m,r['hits'],r['first'],r['second'],r['logical'],round(r['net'],2),r['integrated'],r['jointBrier'])
    print('temporal minus iid',diff['iid'],paired,source,'unmet',sum(not x for x in gates.values()))
    emit('native',dict(primary='temporal-iid',pooled=totals,panels=panels,bySource=bySource,
        deltas=diff,paired=paired,source=source,gates=gates,passedNumerical=all(gates.values()),deploy=False,
        offPolicy='unidentified: zero behavior support for alternative inspection schedules'))


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('enable assertions')
    score()



