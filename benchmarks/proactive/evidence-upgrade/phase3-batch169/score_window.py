"""Independent verification of B169 native file evidence and every joint proposal."""
import gzip,json,re,sys,hashlib
from math import fsum
from urllib.parse import urlsplit
import archive_data as data
from window_oracle import (HERE,base,check,sha,start,plan,learn,HI,LO,GRID,old,
    compare_task,native_hash,js,MODES,UTILITY)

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
    states=start(n)
    prev=None
    head=sha(['window-experiment.v1',c,base.prior])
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
    used=False
    integrated=0.
    early_reads=0
    full_hits=0
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=plan(states,mode,i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i],used)
        check(p,wanted)
        assert p['readProbabilities']==wanted['readProbabilities'] and sum(p['readProbabilities'])==1
        if i>=64:
            assert p['window']['probabilities']==wanted['window']['probabilities']
            assert sum(p['window']['probabilities'])==1
            assert not (p['selected'] is not None and used)
            assert p['block']['remaining']==int(not used)
            if i%2==0:assert not used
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
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=80:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                integrated+=UTILITY[first+2*int(p['selected']==j)][z]
                q=p['quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        states=learn(states,mode,i,samples)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(cursor=i+1,reads=reads,spent=used,samples=samples,weights=sha([s['allocation'] for s in states]),
                         directWeights=sha([s['direct'] for s in states])))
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
    return dict(first=early_reads,second=paid-early_reads,expired=16-paid,integrated=integrated,
        fullNet=complete-charge,hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*16*n-4*lateReads)/10,
        net=logical-charge,cost=sum(cost)+charge,jointBrier=joint/(32*n),rescueBrier=brier/(32*n),
        upperLabels=upper,collectHits=collectHits,fullLogical=complete,
        wallMs=time['wall'],cpuMs=(time['system']+time['user'])/1000),path,decisions

def emit(name,v):
    p=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(v,f,ensure_ascii=False,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),v)



def hosts(raw):
    values=re.findall(r'(?m)^url: (.+)$',raw)
    return {h.lower().rstrip('.') for url in values if (h:=urlsplit(url.strip()).hostname)}

def overlap(data):
    training=json.loads((HERE.parent/'phase3-batch139'/'corpus.json').read_bytes())
    prior_hosts=set()
    for item in training:
        folder=HERE.parent/('phase3-batch'+str(item['batch']))
        name=str(item['index'])
        raw=json.loads((folder/('source-'+name)/'snapshots.json').read_bytes())
        meta=json.loads((folder/('meta-'+name+'.json')).read_bytes())
        for date,*_ in item['archive']:
            for site in meta['spec']['sites']:
                rev=max((stamp,h) for stamp,h in meta['index'][site] if stamp[:10]==date)[1]
                prior_hosts.update(hosts(raw[rev+'/history/'+site+'.yml']))
    def targets(files):
        values=[hosts(x) for x in files.values()]
        return set().union(*values),sum(not v for v in values)
    previous=set()
    for p in (p for i in range(125,169) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json')):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}


def comparisons(panels,totals):
    fields=['logical','net','late','integrated']
    controls=[m for m in MODES if m!='window']
    differences={m:{k:round(totals['window'][k]-totals[m][k],8)
                for k in fields+['hits','jointBrier','rescueBrier','fullNet']} for m in controls}
    paired=[round(r['window']['logical']-r['myopic']['logical'],8) for r in panels]
    gates={m+'.'+k:differences[m][k]>1e-9 for m in controls for k in fields}
    gates['bothTimings']=min(totals['window']['first'],totals['window']['second'])>0
    gates['replication']=sum(delta>1e-9 for delta in paired)>=3
    return differences,paired,gates


def score():
    assert __debug__
    cfg=data.spec()
    assert cfg['arms']==MODES and cfg['version']=='inspection-window.v1'
    assert cfg['costs']==dict(goal=10,reasoning=.2,wait=.1,action=1,verification=.4,miss=.5,read=.4,cpuMs=.001,wallMs=.0001)
    assert cfg['cap']==dict(creditsPerStream=320,panelCpuMs=90000,panelWallMs=180000,modelTokens=0,
        actionsPerStream=96,inspectionsPerPanel=32,perEvaluationPair=1)
    assert read('prior')==base.prior==base.fit.fit()
    inputs=data.materialize()
    assert inputs==read('inputs') and 0<len(inputs['eligible'])<=5
    scope=overlap(inputs)
    assert all(not any(s[k] for k in ('unknown','previous','training','peers')) for s in scope.values())
    assert len(cfg['tapes'])==4 and len(set(map(tuple,cfg['tapes'])))==4
    assert all(len(t)==96 and all(type(x)==int and 0<=x<GRID for x in t) for t in cfg['tapes'])
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        f'{k}-{m}.json.gz' for k in range(4) for m in MODES}
    ids,panels,decisions=set(),[],[]
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    for k in range(4):
        metrics,paths,actions={},{},{}
        for m in MODES:
            metrics[m],paths[m],actions[m]=evaluate(trace(k,m),m,k,inputs,cfg,digest,ids)
            assert paths[m][:64]==paths['window'][:64]
            assert metrics[m]['first']+metrics[m]['second']+metrics[m]['expired']==16
        assert paths['static']==paths['reset']
        assert metrics['first']['second']==metrics['second']['first']==metrics['never']['testReads']==0
        panels.append(metrics)
        decisions.append(actions)
        print('scored panel',k,flush=True)
    totals={m:{key:round(fsum(row[m][key] for row in panels)/(4 if key.endswith('Brier') else 1),8)
                for key in panels[0][m]} for m in MODES}
    delta,paired,gates=comparisons(panels,totals)
    gates['sources']=len(scope)==5
    for m,x in totals.items():
        print(m,x['hits'],x['first'],x['second'],x['logical'],round(x['net'],2),x['integrated'],x['jointBrier'])
    print('Window vs myopic',delta['myopic'],paired,'unmet',sum(not v for v in gates.values()))
    emit('native',dict(panels=panels,pooled=totals,decisions=decisions,overlap=scope,
        primary='window-myopic',deltas=delta,paired=paired,gates=gates,passedNumerical=all(gates.values()),
        deploy=False,offPolicy='unidentified: deterministic allocation excludes other choices'))


if __name__=='__main__':
    if not __debug__ or sys.argv[1:] not in ([],['--record']):raise SystemExit('enable assertions')
    score()
