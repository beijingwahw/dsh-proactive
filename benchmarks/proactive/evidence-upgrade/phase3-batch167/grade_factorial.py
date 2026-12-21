"""Independent verification of B167 native file evidence and every joint proposal."""
import gzip,json,re,sys,hashlib
from math import fsum
from factorial_oracle import *
from records import verify_operations

def read(name):
    return json.loads((HERE/(name+'.json')).read_bytes())

def trace(k,m):
    with gzip.open(HERE/'traces'/f'{k}-{m}.json.gz') as f:return json.load(f)

def evaluate(t,mode,k,inputs,cfg,digest,ids,inv):
    cases=inputs['cases'][k::4]
    tape=cfg['tapes'][k]
    n=len(cases)
    c=t['cfg']
    assert t['protocol']==inputs['protocol'] and t['inputs']==digest and t['panel']==k and len(t['days'])==96
    assert t['node'].startswith(('v24.','v22.'))
    check(c,dict(archiveScope=inputs['protocol'],coinCommitment=sha(tape),tenantId='paired',series=c['series'],firstAt=10000,
                 mode=mode,streams=[x['key'] for x in cases]))
    assert re.fullmatch('[a-f0-9-]{36}',c['series']) and c['series'] not in ids
    ids.add(c['series'])
    states=start(n)
    history={'items':[],'observed':{}}
    decision=daily=None
    answers=[]
    signed=0
    minPrefix=0
    blocked=changed=offers=lateAudit=0
    metric=None
    integrated=[]
    prev=None
    head=sha(['matched-experiment.v1',c,base.prior])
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
    matching=[]
    for i,day in enumerate(t['days']):
        if i==64:
            proof,metric,states=value_receipt.verify(t['audit'],history,mode,tape,inv,cases,ids,states)
            push('audit',proof=t['audit']['proof'])
            decision=proof['decision']
            reads+=len(proof['steps'])
            answers.extend(x['answer'] for x in proof['steps'])
            if mode in ONLINE:
                daily=controller(mode,decision,states,c['archiveScope'],c['streams'])
        expected=daily.offer() if daily else None
        check(day['request'],expected)
        if daily:
            assert day['request']['probabilities']==expected['probabilities']
            push('offer',request=day['request'])
            offers+=int(bool(expected['choices']))
        w=day['witness']
        if expected and expected['next']:
            q=expected['next']
            j,a=q['stream'],q['index']
            assert 64<=a<i and q['operation'] not in [x['operation'] for x in answers]
            prior=t['days'][a]['windows'][j]['fact']
            assert prior['chosen']==q['role'] and not prior['hit'] and prior['inspected'] is None
            correct=dict(operation=q['operation'],revision=q['revision'],qualifies=cases[j]['values'][a][1-q['role']]<=1000)
            check(w,correct)
            daily.accept(q,w)
            answers.append(w)
            reads+=1
            signed-=4
            assert signed>=-LIMIT
            lateAudit+=int(i>=80)
            push('answer',witness=w)
        else:assert w is None
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=plan(states,mode,i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i],decision,daily)
        check(p,wanted)
        assert p['readProbabilities']==wanted['readProbabilities'] and sum(p['readProbabilities'])==1
        if daily:
            assert p['decision']==wanted['decision']
            assert p['authorization']==wanted['authorization']
            blocked+=int(not p['authorization']['allowed'])
            changed+=int(p['selected']!=daily.b)
        elif i>=64:assert p['decision']==decision
        key=sha([c,p,prev])
        assert batch.keys()=={'key','plan','tasks','previous'} and batch['key']==key and batch['previous']==prev
        push('plan',batch=batch)
        worlds=[]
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
            if i>=64:
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=80:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                worlds.append(z)
                q=p['quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        if 48<=i<64:history['observed'][i]=facts
        states,bound=update(states,mode,i,samples,wanted,history,facts,c['archiveScope'],c['streams'],daily)
        if daily:
            # Independent realized prefix using both labels, on common draws.
            ref=0
            for j,(case,first) in enumerate(zip(cases,daily.first,strict=True)):
                bits=[x<=1000 for x in case['values'][i]]
                ref+=observation(bits,case['draws'][i][1],first,j==daily.b)[1]
            signed+=105*(sum(f['hit'] for f in facts)-ref)
            minPrefix=min(minPrefix,signed)
            assert bound['floor']<=signed
            if mode!='free':assert bound['floor']>=-LIMIT
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(bound=bound,cursor=i+1,reads=reads,samples=samples,weights=sha([s['allocation'] for s in states]),
                         directWeights=sha([s['direct'] for s in states])))
        prev=sha([key,facts,state])
        push('commit',state=state)
        check(day['status'],dict(head=head,cursor=i+1,spent=reads,pending=None,bound=[],verified=[]))
        charge=base.meter(day['meter'],time)
        time=day['meter']
        path.append([p['selected'],[x['chosen'] for x in facts],[x['hit'] for x in facts]])
        if i>=64:
            if mode in MATCH:
                samples0=[(q['role'],q['hit']) for q in samples]
                matching.append(dict(index=i,samples=samples0,receipt=day['witness'],order=expected['first'],
                    prior=expected['posterior'],posterior=state['weights'],start=expected['start'],
                    question=expected['choices'][0]['question'] if expected['choices'] else None,
                    opened=day['witness'] is not None))
            paid+=read
            if i>=80:lateReads+=read
            changes=[]
            for selected in p['alternatives']:
                z=worlds[selected]
                f=facts[selected]
                first=p['quotes'][selected]['first']
                changes.append(int(z==1+first and LO<=f['draw']<HI))
            integrated.append(fsum(UTILITY[q['first']+2*int(j==p['selected'])][z]
                for j,(q,z) in enumerate(zip(wanted['quotes'],worlds,strict=True))))
            assert changes[p['selected']]==sum(v['hit'] for v in facts)-sum(s['hit'] for s in samples)
            decisions.append(dict(benefits=changes,first=[q['first'] for q in p['quotes']],selected=p['selected'],
                     hits=[v['hit'] for v in facts],reference=[s['hit'] for s in samples]))
    assert len(integrated)==32 and paid==32 and hits==direct+rescued and reads<=50
    if daily:
        assert len(answers)==daily.used and not metric['audits']
    else:
        check(t['archive'],dict(operations=t['audit']['operations'],opened=t['audit']['opened']))
    if daily:verify_operations(t['archive'],answers,inv,ids)
    metric.update(audits=len(answers),changed=changed,blocked=blocked,offers=offers,
        signed=signed/10,minPrefix=minPrefix/10,lower=daily.floor/10 if daily else None)
    agent=sum(t['audit']['meter'].values())
    charge+=agent/1e6
    assert max(cost)+charge+.4*metric['audits']<=320
    assert time['system']+time['user']+agent<=90000000 and time['wall']<=180000
    logical=(105*hits-22*32*n-4*(paid+metric['audits']))/10
    return dict(integrated=fsum(integrated)-.4*metric['audits'],hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*16*n-4*(lateReads+lateAudit))/10,
        net=logical-charge,cost=sum(cost)+charge+.4*metric['audits'],jointBrier=joint/(32*n),rescueBrier=brier/(32*n),
        upperLabels=upper,collectHits=collectHits,wallMs=time['wall'],cpuMs=(time['system']+time['user']+agent)/1000,
        **metric),path,decisions,matching


def emit(name,v):
    p=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(v,f,ensure_ascii=False,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),v)


from urllib.parse import urlsplit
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
    for p in (p for i in range(125,167) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json')):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}





def verify_match(common,paths,metrics):
    # All four policies must read the same bit of the same immutable task,
    # with the same price, predictive history and behavior up to purchase.
    witness=None
    for i in range(32):
        rows={m:common[m][i] for m in MATCH}
        ref=rows['reconcile']
        for m in MATCH:
            assert rows[m]['samples']==ref['samples'] and rows[m]['order']==ref['order']
        for m in PAID:
            assert rows[m]['receipt']==ref['receipt']
        for left,right in [('reconcile','masked'),('masked','unpaid'),('learn','both'),('unpaid','passive')]:
            for key in ('prior','posterior'):assert rows[left][key]==rows[right][key]
        if witness is None:
            for m in PAID+['unpaid']:
                for key in ('prior','start','question'):assert rows[m][key]==ref[key]
                assert paths[m][63+i]==paths['reconcile'][63+i]
        if ref['receipt']:
            assert witness is None and ref['question']['operation']==ref['receipt']['operation']
            witness=ref['receipt']
    for m in PAID:assert metrics[m]['audits']==int(witness is not None)
    assert paths['masked']==paths['unpaid']
    assert abs(metrics['masked']['logical']-metrics['unpaid']['logical']+.4*int(witness is not None))<1e-8
    if witness is None:
        assert all(paths[m]==paths['unpaid'] for m in PAID)


def score():
    from grade import matches
    data=inventory.data
    cfg=data.spec()
    for file,digest0 in read('freeze').items():
        assert matches(base.ROOT/file,digest0),file
    inputs=data.materialize()
    assert inputs==read('inputs') and 0<len(inputs['eligible'])<=5
    identity={s['repo'].lower() for s in cfg['sources']}
    assert len(identity)==len(cfg['sources']) and 5<=len(identity)<=12
    for i in range(125,167):
        file=HERE.parent/f'phase3-batch{i}'/'protocol.json'
        if file.exists():
            assert identity.isdisjoint(s['repo'].lower() for s in json.loads(file.read_bytes()).get('sources',[])
                if type(s)==dict and 'repo' in s)
    scope=overlap(inputs)
    assert all(not any(s[k] for k in ('unknown','previous','training','peers')) for s in scope.values())
    assert read('prior')==base.prior==base.fit.fit()
    assert len(cfg['tapes'])==4 and len(set(map(tuple,cfg['tapes'])))==4
    assert all(len(t)==96 and all(type(x)==int and 0<=x<GRID for x in t) for t in cfg['tapes'])
    digest=hashlib.sha256((HERE/'inputs.json').read_bytes()).hexdigest()
    inv=inventory.build(inputs)
    modes=cfg['arms']
    assert modes==MODES
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        f'{k}-{m}.json.gz' for k in range(4) for m in modes}
    ids,panels,decisions=set(),[],[]
    for k in range(4):
        metrics,paths,actions,common={},{},{},{}
        for m in modes:
            metrics[m],paths[m],actions[m],common[m]=evaluate(trace(k,m),m,k,inputs,cfg,digest,ids,inv)
            assert paths[m][:64]==paths['reconcile'][:64]
            if m not in ONLINE+['myopic']:
                assert all(x['selected']==metrics[m]['choice'] and x['first']==actions[m][0]['first'] for x in actions[m])
        assert paths['static']==paths['reset']
        for m in ONLINE:
            assert abs(metrics[m]['signed']-metrics[m]['logical']+metrics['none']['logical'])<1e-7
            assert actions[m][0]['first']==actions['none'][0]['first']
            if m!='free':assert metrics[m]['minPrefix']>=-LIMIT/10
        for arm in ('duration',):
            if not metrics[arm]['audits']:assert paths[arm]==paths['limited']
        verify_match(common,paths,metrics)
        panels.append(metrics)
        decisions.append(actions)
    fields=['hits','last','base','rescues','reads','logical','net','jointBrier','rescueBrier','late','audits',
            'integrated','changed','blocked','offers','questions','collectHits','collectLabels']
    totals={m:{key:round(fsum(row[m][key] for row in panels)/(4 if key.endswith('Brier') else 1),8)
                for key in fields} for m in modes}
    for m,x in totals.items():
        print(m,x['hits'],x['last'],x['audits'],x['logical'],round(x['net'],2),x['integrated'])
    gates=dict(sources=len(scope)==5)
    for m in MODES[1:]:
        for key in ['logical','net','late','integrated']:
            gates[m+'.'+key]=totals['reconcile'][key]>totals[m][key]+1e-9
    gates['acquired']=totals['reconcile']['audits']>0
    gates['replication']=sum(x['reconcile']['logical']>x['unpaid']['logical'] for x in panels)>=3
    print('failed',[k for k,v in gates.items() if not v])
    emit('native',dict(panels=panels,pooled=totals,decisions=decisions,overlap=scope,gates=gates,
        passed=all(gates.values()),deploy=False,offPolicy='unidentified'))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    score()
