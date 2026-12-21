"""Independent scorer. Reconstruct native goal, feedback and budget on every task."""
import gzip,sys,json
from math import log,isfinite,fsum
from pathlib import Path
HERE=Path(__file__).resolve().parent
def read(k):return json.loads((HERE/(k+'.json')).read_bytes())
sys.path.insert(0,str(HERE.parent/'phase3-batch152'))
from oracle import forecast,update,HI,LO,GRID,events,bit
sys.path.pop(0)
sys.path.insert(0,str(HERE.parent/'phase3-batch151'))
from audit import old,check,b,js,native_hash,receipt,ROOT,infer
archive=b.module('allocation_archive',HERE/'data.py')
fit=b.module('allocation_prior',HERE.parent/'phase3-batch149'/'fit.py')
sys.path.insert(0,str(HERE))

def load():
    if not __debug__:raise RuntimeError('assertions required')
    raw=(HERE/'freeze.json').read_bytes()
    assert old.sha(raw)=='d9d051697b63b4d54b55e66e518cd72367ad0f0bf9b297f862a5072d877b4a47'
    for name,h in json.loads(raw).items():
        data=(ROOT/name).read_bytes()
        assert h in (old.sha(data),old.sha(data.replace(b'\r\n',b'\n'))),name
    spec=archive.spec()
    used={x['repo'].lower() for x in read('../phase3-batch139/corpus')}
    for i in range(125,154):
        file=HERE.parent/f'phase3-batch{i}'/'protocol.json'
        if file.exists():
            used.update(s['repo'].lower() for s in json.loads(file.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    names={s['repo'].lower() for s in spec['sources']}
    assert len(names)==len(spec['sources'])==14 and not names&used
    prior=read('prior')
    assert prior==fit.fit() and prior['hazard']==0
    tasks=archive.materialize()
    assert tasks==read('inputs') and len(tasks['cases'])==4*len(tasks['eligible'])>0
    return tasks,spec,old.sha((HERE/'inputs.json').read_bytes())


def trace(panel,mode):
    with gzip.open(HERE/'traces'/f'{panel}-{mode}.json.gz') as f:return json.load(f)

prior=read('prior')
cells=prior['cells']
model=old.sha(js([prior['corpus'],cells]).encode())
initial=[1/len(cells)]*len(cells)
def sha(x):return old.sha(js(x).encode())
def start(n):return [dict(direct=initial,allocation=initial) for _ in range(n)]
def net(q,role):
    # Independent integration over all outcomes and the three dispatch bins.
    return 10.5*fsum(p*w*h*sign for z,p in enumerate(q) for sign,j in [(1,role+2),(-1,role)]
                     for (_,h,_),w in events(j,z))-.4

def quote(mass,first):
    q=forecast(cells,mass)
    paid=first+2
    redirect=[(z,p*w) for z,p in enumerate(q) for (k,_,_),w in events(paid,z)
              if not bit(z,first) and k!=first]
    # The upper tail also dispatches away but would do so without a read.
    # Condition on the middle interval only, never the entire alternate arm.
    prob=fsum(w for _,w in redirect)-fsum(p*(GRID-HI)/GRID for z,p in enumerate(q) if not bit(z,first))
    pos=1+first
    conditional=q[pos]/(q[0]+q[pos])
    def after(s):return net(forecast(cells,update(cells,mass,s)),first)
    return dict(first=first,joint=q,net=net(q,first),redirect=prob,conditional=conditional,
        rescued=after(pos),lost=after(0),afterMiss=after(4+2*first))

def plan(states,mode,i,orders,spent):
    n=len(states)
    before=[forecast(cells,s['direct']) for s in states]
    quotes=[quote(s['allocation'],orders[k] if i<32 else int(before[k][1]>before[k][2]+1e-12))
            for k,s in enumerate(states)]
    live=mode in ('full','blind','shuffle') or (mode in ('erase','retain') and i<64)
    horizon=min(4,95-i) if live and i>=32 else 0
    bids=[]
    for j,x in enumerate(quotes):
        rival=max([0.]+[q['net'] for k,q in enumerate(quotes) if k!=j])
        mu=x['conditional']
        future=horizon*x['redirect']*(mu*max(0,x['rescued']-rival)+(1-mu)*max(0,x['lost']-rival)-max(0,x['afterMiss']-rival))
        bids.append(dict(rival=rival,future=max(0.,future),value=x['net']+max(0.,future)))
    top=max(x['value'] for x in bids)
    order=[(i-32+k)%n for k in range(n)]
    win=None
    if i>=32 and mode!='free':
        if mode=='round':win=order[0]
        elif top>1e-10:win=next(j for j in order if bids[j]['value']>=top-1e-10 and bids[j]['value']>0)
    return dict(version='inspection-allocation.v1',mode=mode,model=model,index=i,horizon=horizon,orders=orders,
        ordering=[[.5,.5] if i<32 else [1-q['first'],q['first']] for q in quotes],direct=before,quotes=quotes,
        options=bids,candidates=['none']+[str(j)+'/s'+str(q['first']) for j,q in enumerate(quotes)],
        probabilities=[int(win is None)]+[int(win==j) for j in range(n)],selected=win,remaining=64-spent,price=.4)

def advance(states,mode,i,facts):
    out=[]
    for j,s in enumerate(states):
        e=facts[j-1 if mode=='shuffle' else j]
        k,h,other=e['role'],e['hit'],e['disclosed']
        def posterior(m,extra):
            # Compute the likelihood by enumerating the compatible hidden
            # outcomes, in the runtime's addition order for the byte digest.
            accepted=[z for z in range(4) if bit(z,k)==h and (extra is None or bit(z,1-k)==extra)]
            weights=[p*fsum(q[z] for z in accepted) for p,q in zip(m,cells,strict=True)]
            norm=0.
            for p in weights:norm+=p
            return [p/norm for p in weights]
        if mode=='static' or (mode=='frozen' and i>=32):out.append(s);continue
        direct=posterior(s['direct'],None)
        allocation=posterior(s['allocation'],other)
        if mode in ('free','blind','round','marginal') or (mode=='erase' and i==63):allocation=direct
        if mode in ('retain','erase') and i>=64:allocation=s['allocation']
        out.append(dict(direct=direct,allocation=allocation))
    return start(len(states)) if mode=='reset' else out

def compare_task(t,cfg,j,i,key,plan):
    first=plan['quotes'][j]['first']
    ordered=[old.S[first],old.S[1-first]]
    enabled=j==plan['selected']
    check(t,dict(key=key,stream=cfg['streams'][j],index=i,id=f"{cfg['series']}-{j}-{i}",tenantId='paired',
        at=10000+3000*i,ordered=ordered,enable=enabled,selected='inspect:'+ordered[0] if enabled else 'none',
        budget=dict(actions=1,reads=int(enabled),maxCredits=2.6,modelTokens=0)))

def meter(m,prev):
    assert set(m)==set(prev) and all(type(v) in (float,int) and isfinite(v) and v>=prev[k] for k,v in m.items())
    return (m['system']+m['user'])/1e6+m['wall']*.0001

def evaluate(panel,mode,cases,t,ids,protocol,digest):
    cfg=t['cfg']
    n=len(cases)
    check(cfg,dict(tenantId='paired',series=cfg['series'],firstAt=10000,mode=mode,streams=[c['key'] for c in cases]))
    assert cfg['series'] and cfg['series'] not in ids and t['panel']==panel
    ids.add(cfg['series'])
    assert len(t['days'])==96 and t['inputs']==digest and t['protocol']==protocol
    assert t['node'].startswith(('v22.','v24.'))
    states=start(n)
    prev=None
    head=sha(['inspection-queue.v1',cfg,prior])
    seq=0
    def push(event):
        nonlocal head,seq
        seq+=1
        head=sha([head,seq,js(event)])
    taskCosts=[0.]*n
    cost=charge=baseCharge=0.
    time=dict(user=0,system=0,wall=0.)
    reads=hits=last=lateReads=base=rescues=redirects=0
    brier=expected=premium=0.
    path=[]
    audit=[]
    for i,day in enumerate(t['days']):
        batch=json.loads(day['admission'])
        a=batch['plan']
        orig=plan(states,mode,i,[c['swaps'][i] if i<32 else 0 for c in cases],reads)
        check(a,orig)
        assert a['probabilities']==orig['probabilities'] and sum(a['probabilities'])==1
        key=sha([cfg,a,prev])
        assert batch.keys()=={'key','plan','tasks','previous'} and batch['key']==key and batch['previous']==prev
        push(dict(kind='plan',batch=batch))
        assert len(batch['tasks'])==len(day['windows'])==n
        facts=[]
        samples=[]
        hidden=[]
        actual=0
        for j,(c,task,w) in enumerate(zip(cases,batch['tasks'],day['windows'],strict=True)):
            compare_task(task,cfg,j,i,key,orig)
            assert w['receipt']==js(task) and w['binding']==native_hash(w)
            r,truth,hit,lift,work=old.native(w,i,task,c,ids)
            assert work<=task['budget']['maxCredits']+1e-10
            cost+=work
            taskCosts[j]+=work
            chosen=old.S.index(r['decision']['chosenModel'])
            info=r['information']
            probe=info.get('observation')
            d=c['draws'][i][1]
            fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],chosen=chosen,
                hit=bool(hit),query=info['decision']['id'],inspection=probe['operationId'] if probe else None,
                inspected=probe['qualifies'] if probe else None,observedAt=r['observation']['at'],draw=d)
            check(w['fact'],fact)
            push(dict(kind='bind',j=j,key=w['binding']))
            push(dict(kind='fact',j=j,fact=w['fact']))
            facts.append(w['fact'])
            first=a['quotes'][j]['first']
            ref=first^int(d>=HI)
            label=truth[old.S[ref]]
            if ref!=chosen:
                assert task['enable'] and not label and LO<=d<HI and probe['qualifies'] is False
                redirects+=1
            samples.append(dict(role=ref,hit=label,disclosed=bool(hit) if ref!=chosen else None))
            assert hit-int(label)==lift
            actual+=hit
            charge=meter(w['meter'],time)
            time=w['meter']
            if i>=32:
                base+=int(label)
                rescues+=lift
                z=2*int(truth['s0'])+int(truth['s1'])
                hidden.append(int(z==1+first and LO<=d<HI))
                brier+=fsum((v-int(k==z))**2 for k,v in enumerate(a['quotes'][j]['joint']))
        states=advance(states,mode,i,samples)
        paid=a['selected'] is not None
        reads+=int(paid)
        state=day['state']
        check(state,dict(cursor=i+1,spent=reads,evidence=samples,
            direct=[forecast(cells,s['direct']) for s in states],
            allocation=[forecast(cells,s['allocation']) for s in states],weights=sha(states)))
        prev=sha([key,facts,state])
        push(dict(kind='commit',state=state))
        check(day['status'],dict(cursor=i+1,spent=reads,previous=prev,head=head,pending=None,bound=[],verified=[]))
        charge=meter(day['meter'],time)
        time=day['meter']
        if i==63:baseCharge=charge
        path.append([a['selected'],[v['chosen'] for v in facts],actual])
        if i>=32:
            hits+=actual
            if i>=64:last+=actual;lateReads+=int(paid)
            winner=a['selected']
            if paid:
                expected+=a['quotes'][winner]['net']
                premium+=a['options'][winner]['future']
            audit.append([winner,hidden,[x['first'] for x in a['quotes']],[x['net'] for x in a['quotes']]])
    logical=(105*hits-4*reads-22*64*n)/10
    late=(105*last-4*lateReads-22*32*n)/10
    assert reads<=64 and hits==base+rescues and redirects<=reads and cost+charge<=320*n
    # Conservative per-source check. Charging the entire shared overhead
    # to even the most expensive stream still fits the single-stream cap.
    assert max(taskCosts)+charge<=320
    assert time['user']+time['system']<=90000000 and time['wall']<=180000
    return dict(hits=hits,reads=reads,last=last,lateReads=lateReads,base=base,logical=logical,late=late,
        redirects=redirects,rescues=rescues,expected=expected,premium=premium,brier=brier/(64*n),
        net=logical-charge,lateNet=late-(charge-baseCharge),credits=cost+charge,cpuMs=(time['user']+time['system'])/1000,
        wallMs=time['wall'],path=path,audit=audit)

def grade():
    data,spec,digest=load()
    modes=data['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={f'{k}-{m}.json.gz' for k in range(4) for m in modes}
    panels=[]
    ids=set()
    for k in range(4):
        series=data['cases'][k::4]
        scores={}
        for m in modes:
            scores[m]=evaluate(k,m,series,trace(k,m),ids,data['protocol'],digest)
        for m,x in scores.items():
            assert x['path'][:32]==scores['full']['path'][:32]
            if m not in ('static','reset','shuffle','frozen'):
                assert x['base']==scores['free']['hits']
                assert [r[2] for r in x['audit']]==[r[2] for r in scores['free']['audit']]
        assert scores['static']['path']==scores['reset']['path']
        assert scores['retain']['path'][:64]==scores['erase']['path'][:64]==scores['full']['path'][:64]
        panels.append(scores)
    pooled={m:{k:round(fsum(row[m][k] for row in panels)/(4 if k=='brier' else 1),8)
              for k in panels[0][m] if k not in ('path','audit')} for m in modes}
    return dict(protocol=data['protocol'],inputs=digest,panels=panels,pooled=pooled)

def emit(name,result):
    if not __debug__:raise RuntimeError('enable assertions')
    if sys.argv[1:]==['--record']:
        with (HERE/(name+'.json')).open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),result)

if __name__=='__main__':
    result=grade()
    for m,x in result['pooled'].items():
        print(m,*[round(x[k],3) for k in ('hits','last','reads','redirects','rescues','logical','net','late','brier','premium')])
    emit('scores',result)
