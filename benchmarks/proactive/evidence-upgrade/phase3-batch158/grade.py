"""Read facts back from native artifacts, recompute all policies from past labels."""
import sys,json,gzip,hashlib,re
from pathlib import Path
from math import fsum,log
from urllib.parse import urlsplit
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'phase3-batch154'))
import score as base
from score import old,check,js,sha,start,advance,compare_task,native_hash,HI,LO,GRID,ROOT,fit
data=base.b.module('trial_data',HERE/'data.py')
def read(name):return json.loads((HERE/(name+'.json')).read_bytes())
def matches(p,digest):
    raw=p.read_bytes()
    if hashlib.sha256(raw).hexdigest()==digest:return True
    if HERE in p.parents or p.suffix not in {'.ts','.mjs','.py','.json','.sha256'}:return False
    # Older tracked sources used LF, CRLF or CRLF on the final line only.
    # Git's autocrlf changes those bytes. Reconstruct only these exact variants.
    lf=raw.replace(b'\r\n',b'\n')
    candidates=[lf,lf.replace(b'\n',b'\r\n')]
    if lf.endswith(b'\n'):candidates.append(lf[:-1]+b'\r\n')
    return any(hashlib.sha256(v).hexdigest()==digest for v in candidates)
def bind():
    def h(p):return hashlib.sha256(p.read_bytes()).hexdigest()
    for name,digest in read('freeze').items():
        assert matches(ROOT/name,digest),name
    config=data.spec()
    used={x['repo'].lower() for x in base.read('../phase3-batch139/corpus')}
    for i in range(125,158):
        file=HERE.parent/f'phase3-batch{i}'/'protocol.json'
        if file.exists():used.update(x['repo'].lower() for x in json.loads(file.read_bytes()).get('sources',[]) if type(x)==dict and 'repo' in x)
    names={s['repo'].lower() for s in config['sources']}
    assert len(names)==len(config['sources'])==13 and names.isdisjoint(used)
    assert read('prior')==fit.fit()==base.prior
    tasks=data.materialize()
    assert tasks==read('inputs')
    assert len(config['tapes'])==4 and len(set(map(tuple,config['tapes'])))==4
    assert all(len(t)==96 and all(type(u)==int and 0<=u<GRID for u in t) for t in config['tapes'])
    return tasks,config,h(HERE/'inputs.json')

def trace(k,m):
    with gzip.open(HERE/'traces'/f'{k}-{m}.json.gz') as f:return json.load(f)

previous=base.b.module('b156',HERE.parent/'phase3-batch156/grade.py')

def plan(states,mode,i,orders,spent,coin,weights):
    p=previous.plan(states,mode,i,orders,spent,coin)
    if not mode.startswith('mix'):return p
    quotes=[]
    for s,(x,y),q in zip(states,weights,p['quotes'],strict=True):
        mass=[x*a+y*b for a,b in zip(s['allocation'],s['direct'],strict=True)]
        quotes.append(base.quote(mass,q['first']))
    high=max(q['net'] for q in quotes)
    n=len(states)
    order=[(max(0,i-32)+k)%n for k in range(n)]
    pick=next((k for k in order if quotes[k]['net']>=high-1e-10),None) if high>1e-10 else None
    rivals=(pick,p['mask']) if i>=48 and mode=='mix-random' else (pick,pick)
    if i<48:rivals=(p['selected'],)*2
    options=[None,*range(n)]
    lottery=rivals[0]!=rivals[1]
    p.update(version='inspection-mixture.v1',weights=weights,mixture=quotes,proposal=pick,
             selected=rivals[2*coin//GRID],probabilities=[rivals.count(j)/2 for j in options],lottery=lottery)
    return p

def predictive(p,e,j):
    # Enumerate compatible outcomes using only the reference and the disclosed
    # collection label. Test labels from a redirect cannot enter these odds.
    z=[k for k in range(4) if base.bit(k,e['role'])==e['hit'] and
       (p['index']>=48 or e['disclosed'] is None or base.bit(k,1-e['role'])==e['disclosed'])]
    return [fsum(p[name][j]['joint'][k] for k in z) for name in ('quotes','reference','mixture')]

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
    mix=mode.startswith('mix')
    head=sha(['inspection-mixture-experiment.v1' if mix else 'inspection-experiment.v1',c,base.prior])
    weights=[[.5,.5] for _ in states]
    losses=[[0.,0.,0.] for _ in states]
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
    path=[]
    logs=[]
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        p=batch['plan']
        wanted=plan(states,mode,i,[x['swaps'][i] if i<32 else 0 for x in cases],reads,tape[i],weights)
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
            samples.append(dict(role=role,hit=reference,disclosed=bool(hit) if role!=chosen else None))
            base.meter(w['meter'],time)
            time=w['meter']
            if 32<=i<48:
                early+=lift
                extra+=int(role!=chosen)
            if i>=48:
                hits+=hit
                direct+=reference
                rescued+=lift
                if i>=72:last+=hit
                z=2*int(truth['s0'])+int(truth['s1'])
                # Evaluate the forecast used by the selected pricing policy, before dispatch.
                useRef=mode in ('mask','static','reset','frozen')
                useRef=useRef or mode=='mix-random' and p['lottery'] and p['selected']==p['mask']
                q=p['reference' if useRef else 'mixture' if mix else 'quotes'][j]['joint']
                joint+=fsum((x-int(y==z))**2 for y,x in enumerate(q))
                brier+=((HI-LO)/GRID*q[1+first]-int(LO<=draw<HI and z==1+first))**2
        if mix and i>=32:
            for j,e in enumerate(samples):
                likelihood=predictive(wanted,e,j)
                losses[j]=[v-log(x) for v,x in zip(losses[j],likelihood,strict=True)]
                if mode!='mix-fixed':
                    a,b=[x*y for x,y in zip(weights[j],likelihood[:2],strict=True)]
                    weights[j]=[a/(a+b),b/(a+b)]
                    u,v,m=losses[j]
                    assert m<=min(u,v)+log(2)+1e-9
        states=previous.learn(states,'shuffle' if mode=='mix-shuffle' else mode,i,samples)
        read=int(p['selected'] is not None)
        reads+=read
        state=day['state']
        check(state,dict(cursor=i+1,reads=reads,samples=samples,weights=sha([s['allocation'] for s in states]),
                         directWeights=sha([s['direct'] for s in states]),
                         **(dict(mixtureWeights=weights) if mix else {})))
        prev=sha([key,facts,state])
        push('commit',state=state)
        check(day['status'],dict(head=head,cursor=i+1,spent=reads,pending=None,bound=[],verified=[]))
        charge=base.meter(day['meter'],time)
        time=day['meter']
        path.append([p['selected'],[x['chosen'] for x in facts],[x['hit'] for x in facts]])
        if i>=48:
            paid+=read
            if i>=72:lateReads+=read
            # Only the behavior receipts. No alternate endpoint or score.
            if mode=='mix-random':
                logs.append(dict(panel=k,index=i,key=key,plan=p,facts=facts))
    assert hits==direct+rescued and reads<=64 and max(cost)+charge<=320
    assert time['system']+time['user']<=90000000 and time['wall']<=180000
    logical=(105*hits-22*48*n-4*paid)/10
    return dict(hits=hits,last=last,reads=reads,testReads=paid,lateReads=lateReads,base=direct,
        rescues=rescued,collectRescues=early,collectLabels=extra,logical=logical,late=(105*last-22*24*n-4*lateReads)/10,
        net=logical-charge,cost=sum(cost)+charge,jointBrier=joint/(48*n),rescueBrier=brier/(48*n),
        **(dict(memoryLoss=sum(x[0] for x in losses),directLoss=sum(x[1] for x in losses),
                mixtureLoss=sum(x[2] for x in losses)) if mix else {}),
        wallMs=time['wall'],cpuMs=(time['system']+time['user'])/1000),path,logs

def emit(name,v):
    p=HERE/(name+'.json')
    if sys.argv[1:]==['--record']:
        with p.open('x',encoding='utf8',newline='\n') as f:json.dump(v,f,ensure_ascii=False,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),v)

def lineage(inputs):
    # Only registered IDs and metadata are exported to the linking scorer.
    assert inputs['cases'] and len(inputs['cases'])==len(inputs['eligible'])*4
    for i in range(0,len(inputs['cases']),4):
        group=inputs['cases'][i:i+4]
        for j,x in enumerate(group):
            assert x['values']==[v[::-1] if j%2 else v for v in group[0]['values']]
    return dict(protocol=inputs['protocol'],dates=inputs['dates'],eligible=inputs['eligible'],
                cases=[dict(key=c['key']) for c in inputs['cases']])

def grade():
    inputs,cfg,digest=bind()
    modes=cfg['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={f'{k}-{m}.json.gz' for k in range(4) for m in modes}
    ids=set()
    panels=[]
    logs=[]
    warmup=[]
    for k in range(4):
        metrics={}
        paths={}
        for m in modes:
            run=trace(k,m)
            metrics[m],paths[m],log=evaluate(run,m,k,inputs,cfg,digest,ids)
            if m=='mix-random':
                warmup.append([dict(orders=json.loads(day['admission'])['plan']['orders'],
                                    facts=[w['fact'] for w in day['windows']]) for day in run['days'][:48]])
            logs+=log
        for m in modes:
            assert paths[m][:32]==paths['mix-random'][:32]
            if m not in ('frozen','static','reset'):
                assert metrics[m]['base']==metrics['free']['hits']
                if m!='free':assert paths[m][:48]==paths['mix-random'][:48]
        assert paths['static']==paths['reset']
        for row,decision,baseline in zip(logs[-48:],paths['mix'][48:],paths['mask'][48:],strict=True):
            assert row['plan']['proposal']==decision[0] and row['plan']['mask']==baseline[0]
        panels.append(metrics)
    pooled={m:{k:round(fsum(r[m][k] for r in panels)/(4 if k.endswith('Brier') else 1),8)
               for k in panels[0][m]} for m in modes}
    for m,r in pooled.items():print(m,r['hits'],r['last'],r['rescues'],r['logical'],round(r['net'],2))
    emit('lineage',lineage(inputs))
    emit('warmup',warmup)
    emit('logs',logs)
    scope=overlap(inputs)
    assert all(not (s['unknown'] or s['peers'] or s['training'] or s['previous']) for s in scope.values())
    emit('scores',dict(panels=panels,pooled=pooled,overlap=scope))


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
    for p in (p for i in range(125,158) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json')):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}




if __name__=="__main__":
    if not __debug__:raise RuntimeError("enable assertions")
    grade()
