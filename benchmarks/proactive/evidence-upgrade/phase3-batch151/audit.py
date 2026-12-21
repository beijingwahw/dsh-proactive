"""Independent finite-state calculation. Hidden states evolve by the B147
explicit transition matrix. No task labels are available to admission."""
import sys,json,gzip
from pathlib import Path
from math import fsum,isfinite,log
HERE=Path(__file__).resolve().parent
BASE=HERE.parent/'phase3-batch149'
sys.path.insert(0,str(BASE))
from reference import b,old,check,js,ROOT
archive=b.module('write_data',HERE/'data.py')
sys.path.insert(0,str(HERE))
read=lambda k:json.loads((HERE/(k+'.json')).read_bytes())
LO,HI=old.LO,old.HI
POLICIES=['actual','selection','binary','full']
CATEGORIES=['far-pass','near-pass','near-fail','far-fail']
MODEL=old.sha(js(b.prior).encode())

def load():
    if not __debug__:raise RuntimeError('enable assertions')
    raw=(HERE/'freeze.json').read_bytes()
    assert old.sha(raw)=='77b0942247c78cf4114221997fc17cb0ea2805c1333985aeaec9240729bced36'
    for key,h in json.loads(raw).items():
        v=(ROOT/key).read_bytes()
        assert h in (old.sha(v),old.sha(v.replace(b'\r\n',b'\n'))),key
    cfg=archive.spec()
    used=set(x['repo'].lower() for x in read('../phase3-batch139/corpus'))
    for n in range(125,151):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    names={s['repo'].lower() for s in cfg['sources']}
    assert len(names)==len(cfg['sources'])==9 and names.isdisjoint(used)
    assert read('prior')==b.fit()==b.prior
    data=archive.materialize()
    assert data==read('inputs') and len(data['cases'])==len(data['eligible'])*4>0
    return data,cfg,old.sha((HERE/'inputs.json').read_bytes())

def mix(w,rows):
    return [fsum(a*x for a,x in zip(w,column,strict=True)) for column in zip(*rows,strict=True)]

def seed(mode):
    return [int(m==mode) for m in POLICIES] if mode in POLICIES else [.25]*4

def start(mode):
    return dict(bank=[b.initialize('free')]*4,weights=seed(mode),testRole=None,support=0,locked=0,spent=0)

def forecast(pair):
    a,c=map(b.mean,pair)
    return dict(p=[a,c],joint=[(1-a)*(1-c),(1-a)*c,a*(1-c),a*c])

def plan(state,i,order,mode):
    train=i<32
    offer=not train and i%4==0
    rows=list(map(forecast,state['bank']))
    w=state['weights']
    joint=mix(w,[x['joint'] for x in rows])
    p=[joint[2]+joint[3],joint[1]+joint[3]]
    first=order if train else b.choose(p) if offer else state['locked']
    gross=10.5*(HI-LO)*joint[first+1]/2**48 if offer else None
    paid=mode!='free' and offer and gross>.4 and state['spent']<16
    choice=first+1 if paid else 0
    labels=['stop','s0','s1'] if offer else ['stop']
    return dict(version='paired-write.v1',model=MODEL,mode=mode,index=i,
        order=order if train else None,ordering=[.5,.5] if train else [1-first,first],first=first,
        p=p,joint=joint,branches=rows,weights=w,policies=POLICIES,testRole=state['testRole'],support=state['support'],
        candidates=labels,choice=choice,probabilities=[int(x==choice) for x in range(len(labels))],
        gross=gross,price=.4,remaining=16-state['spent'])

def receipt(plan,series,prev):
    i=plan['index']
    ordered=[old.S[plan['first']],old.S[1-plan['first']]]
    enabled=bool(plan['choice'])
    return dict(**plan,id=series+'-'+str(i),tenantId='paired',at=10000+i*3000,previous=prev,ordered=ordered,
        enable=enabled,selected='inspect:'+ordered[0] if enabled else 'none',
        budget=dict(actions=1,reads=int(enabled),maxCredits=2.6,modelTokens=0))

def infer(first,chosen,paid,d):
    assert type(d)==int and 0<=d<2**48
    feasible=[v for v in [False,True] if chosen==first^int(d>=(LO if paid and not v else HI))]
    assert feasible
    return feasible[0] if len(feasible)==1 else None

def future(w):
    return b.mean(w)+b.mean(b.move(w))+b.mean(b.move(b.move(w)))

def consume(state,a,chosen,value,inspected,draw,flip):
    i=a['index']
    mode=a['mode']
    offer=i>=32 and i%4==0
    commit=i>=32 and i%4==3
    frozen=mode in ['reset','static'] or mode=='frozen' and i>=32
    first=a['first']
    inferred=infer(first,chosen,bool(a['choice']),draw)
    assert bool(a['choice'])==(inspected is not None)
    if inspected is not None:
        assert inferred is None or inferred==(inspected<=1000)
        if first==chosen:assert inspected==value
    z=b.symbol(value,False)
    extra=inspected is not None and first!=chosen
    role=chosen^flip
    codes=[None]*4
    if extra:
        if inferred is not None:codes[1]=(int(not inferred),True)
        codes[2]=(b.symbol(inspected,True),True)
        codes[3]=(b.symbol(inspected,False),False)
    names=['none' if code is None else (['pass','fail'] if code[1] else CATEGORIES)[code[0]] for code in codes]
    test=(first^flip if extra and not frozen else None) if offer else state['testRole']
    validate=test==role and not offer
    support=state['support']+int(validate)
    likelihood=None
    weights=a['weights']
    if validate:
        # Use the original branch receipts, never the posterior of this step.
        likelihood=[x['p'][role] if value<=1000 else 1-x['p'][role] for x in a['branches']]
        if mode!='equal':
            raw=[p*l for p,l in zip(weights,likelihood)]
            weights=[p/fsum(raw) for p in raw]
    bank=[]
    for pair,code in zip(state['bank'],codes):
        if frozen:bank.append(pair);continue
        w=pair.copy()
        w[role]=b.observe(w[role],z,False)[1]
        if code:w[1-role]=b.observe(w[1-role],*code)[1]
        bank.append(list(map(b.move,w)))
    scores=mix(weights,[[future(x) for x in pair] for pair in bank]) if offer else None
    locked=b.choose(scores) if offer else state['locked']
    mass=None
    if commit:
        mass=[mix(weights,[pair[r] for pair in bank]) for r in [0,1]]
        bank=[mass]*4
    spent=state['spent']+int(inspected is not None)
    result=dict(cursor=i+1,spent=spent,inferred=inferred,routes=names,actual=CATEGORIES[z],learnRole=role,
        flip=flip,disabled=frozen,locked=locked,scores=scores,likelihood=likelihood,posterior=weights,
        testRole=test,support=support,committed=commit,mass=mass)
    update=dict(bank=bank,weights=seed(mode) if commit else weights,testRole=None if commit else test,
        support=0 if commit else support,locked=locked,spent=spent)
    return update,result

def trace(key,mode):
    with gzip.open(HERE/'traces'/f'{key}-{mode}.json.gz') as f:return json.load(f)

def native_hash(w):
    digest=w['saved']['records'][0]['information'].get('observation',{}).get('digest')
    raw='['+w['receipt']+','+w['before'][1:-1]+','+w['decision']+','+js(digest)+']'
    return old.sha(raw.encode())

def emit(name,result):
    if sys.argv[1:]==['--record']:
        with (HERE/(name+'.json')).open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),result)

def evaluate(c,t,mode,ids,protocol,digest):
    assert t['protocol']==protocol and t['inputs']==digest and t['key']==c['key']
    series=t['cfg']['series']
    assert series and series not in ids and len(t['windows'])==96
    ids.add(series)
    assert t['node'].startswith(('v22.','v24.'))
    check(t['cfg'],dict(tenantId='paired',mode=mode,series=series,firstAt=10000))
    last=start(mode)
    budget=dict(distinct=0,entailed=0,novelBit=0,validated=0,unsupported=0,tests=0,updated=0)
    prev=None
    path=[]
    costs=[]
    loss=[]
    brier=[]
    meter=dict(user=0,system=0,wall=0.)
    for i,w in enumerate(t['windows']):
        a=json.loads(w['receipt'])
        check(a,receipt(plan(last,i,c['swaps'][i] if i<32 else 0,mode),series,prev))
        assert w['binding']==native_hash(w)
        r,y,hit,rescue,cost=old.native(w,i,a,c,ids)
        assert cost<=2.6+1e-12
        costs.append(cost)
        chosen=old.S.index(r['decision']['chosenModel'])
        z=r['information'].get('observation')
        extra=z['qualifies'] if z else None
        fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],chosen=chosen,
                  hit=bool(hit),query=r['information']['decision']['id'],inspection=z['operationId'] if z else None,
                  inspected=extra,observedAt=r['observation']['at'])
        value=c['values'][i][chosen]
        inspected=c['values'][i][a['first']] if z else None
        last,state=consume(last,a,chosen,value,inspected,c['draws'][i][1],c['flips'][i] if mode=='shuffle' else 0)
        if z and chosen!=a['first']:
            budget['distinct']+=1
            budget['novelBit' if state['inferred'] is None else 'entailed']+=1
        if state['likelihood']:budget['tests']+=1
        if state['committed'] and state['testRole'] is not None:
            budget['validated' if state['support'] else 'unsupported']+=1
            if any(abs(x-y)>1e-10 for x,y in zip(state['posterior'],seed(mode))):budget['updated']+=1
        result=w['result']
        check(result['fact'],fact)
        check(result['state'],state)
        assert set(result)=={'fact','state','anchor'}
        prev=old.sha(js([prev,result['fact'],result['state']]).encode())
        assert result['anchor']==prev
        m=w['meter']
        assert m.keys()==meter.keys() and all(type(v) in (float,int) and isfinite(v) and v>=meter[k] for k,v in m.items())
        meter=m
        path.append([a['choice'],a['first'],chosen,hit,rescue])
        if i>=32:
            pair=a['joint']
            loss.append(-log(pair[2*int(y['s0'])+int(y['s1'])]))
            brier.append(fsum((pair[3]+pair[2-k]-int(y[role]))**2 for k,role in enumerate(old.S))/2)
    assert last['spent']<=16
    hits=sum(r[3] for r in path[32:])
    later=sum(r[3] for i,r in enumerate(path) if i>=32 and i%4)
    logical=(105*hits-64*22-4*last['spent'])/10
    check(logical,10*hits-fsum(costs[32:]))
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    charge=.001*cpu+.0001*wall
    assert cpu<=90000 and wall<=180000 and fsum(costs)+charge<=320
    return dict(hits=hits,later=later,immediate=hits-later,reads=last['spent'],logical=logical,net=logical-charge,
        cpuMs=cpu,wallMs=wall,credits=fsum(costs)+charge,jointLogLoss=fsum(loss)/64,brier=fsum(brier)/64,path=path,**budget)

def aggregate(series,arms):
    out={}
    for mode in arms:
        group=[x['scores'][mode] for x in series]
        d={k:fsum(x[k] for x in group) for k in ['hits','later','immediate','reads','logical','net','distinct','entailed','novelBit','validated','unsupported','tests','updated']}
        d.update({k:fsum(x[k] for x in group)/len(group) for k in ['jointLogLoss','brier']})
        out[mode]=d
    return out

def grade():
    data,spec,digest=load()
    arms=spec['arms']
    assert {p.name for p in (HERE/'traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in arms}
    seen=set()
    series=[]
    for c in data['cases']:
        meta=next(x for x in spec['cases'] if x['key']==c['key'])
        scores={}
        for m in arms:
            scores[m]=evaluate(c,trace(c['key'],m),m,seen,data['protocol'],digest)
            assert scores[m]['path'][:32]==scores['adaptive']['path'][:32]
        assert scores['reset']['path']==scores['static']['path']
        series.append(dict(key=c['key'],source=meta['source'],order=meta['order'],repeat=meta['repeat'],scores=scores))
    sources={str(i):aggregate([r for r in series if r['source']==i],arms) for i in data['eligible']}
    assert len(series)==4*len(sources)>0
    return dict(protocol=data['protocol'],inputs=digest,pooled=aggregate(series,arms),sources=sources,series=series)


if __name__=='__main__':
    result=grade()
    for name,row in result['pooled'].items():print(name,row)
    emit('scores',result)
