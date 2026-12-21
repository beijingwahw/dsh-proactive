"""Independent scorer. Reconstruct native goal, feedback and budget on every task."""
import gzip,sys,json
from math import log,isfinite,fsum
from pathlib import Path
HERE=Path(__file__).resolve().parent
def read(k):return json.loads((HERE/(k+'.json')).read_bytes())
sys.path.insert(0,str(HERE.parent/'phase3-batch152'))
from oracle import choose,solve,forecast,update,HI,GRID,events
sys.path.pop(0)
sys.path.insert(0,str(HERE.parent/'phase3-batch151'))
from audit import old,check,b,js,native_hash,receipt,ROOT,infer
archive=b.module('recovery_archive',HERE/'data.py')
fit=b.module('recovery_prior',HERE.parent/'phase3-batch149'/'fit.py')
sys.path.insert(0,str(HERE))
labels=['direct:s0','direct:s1','inspect:s0','inspect:s1']
def load():
    if not __debug__:raise RuntimeError('assertions required')
    raw=(HERE/'freeze.json').read_bytes()
    assert old.sha(raw)=='f3a95b0722d8d837495e32f92871178b4835d0fab3cd175128bb6177dc03dd36'
    for name,h in json.loads(raw).items():
        data=(ROOT/name).read_bytes()
        assert h in (old.sha(data),old.sha(data.replace(b'\r\n',b'\n'))),name
    spec=archive.spec()
    used={x['repo'].lower() for x in read('../phase3-batch139/corpus')}
    for i in range(125,153):
        file=HERE.parent/f'phase3-batch{i}'/'protocol.json'
        if file.exists():
            used.update(s['repo'].lower() for s in json.loads(file.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    names={s['repo'].lower() for s in spec['sources']}
    assert len(names)==len(spec['sources'])==12 and not names&used
    prior=read('prior')
    assert prior==fit.fit() and prior['hazard']==0
    tasks=archive.materialize()
    assert tasks==read('inputs') and len(tasks['cases'])==4*len(tasks['eligible'])>0
    return tasks,spec,old.sha((HERE/'inputs.json').read_bytes())

def trace(key,mode,folder='traces'):
    with gzip.open(HERE/folder/f'{key}-{mode}.json.gz') as f:return json.load(f)

def start(mode):
    rows=read('prior')['cells']
    if mode!='original':
        rows.extend([[x/128 for x in row] for row in [[125,1,1,1],[1,1,1,125]]])
    return dict(rows=rows,mass=[1/len(rows)]*len(rows),used=False,spent=0,locked=0,misses=0,last=None,
        model=old.sha(js([read('prior')['corpus'],rows]).encode()))

def plan(s,i,order,mode):
    train=i<32
    q=forecast(s['rows'],s['mass'])
    strategy='free' if mode=='free' else 'adaptive'
    quote=solve(s['rows'],s['mass'],2-i%4,not s['used'],strategy) if not train and i%4<2 else None
    ref=order if train else quote['action'] if quote else s['locked']
    candidates=labels[:len(quote['options']) if quote else 2]
    drought=i>=32 and s['misses']>=4
    rotate=drought and mode in ('full','rotate','actual','free','frozen','shuffle')
    patrol=drought and mode in ('full','patrol','actual','frozen','shuffle') and i%8==0
    if ref>=2:action=ref
    elif patrol:action=2+ref
    elif rotate:
        assert s['last'] is not None
        action=1-s['last']
    else:action=ref
    one=[]
    for j in range(len(candidates)):
        h=fsum(p*prob*hit for z,p in enumerate(q) for (_,hit,_),prob in events(j,z))
        one.append(dict(hit=h,net=10.5*h-2.2-.4*(j>=2)))
    return dict(version='paired-recovery.v1',model=s['model'],mode=mode,index=i,order=order if train else None,
        first=action%2,action=action,choice=action-1 if action>=2 else 0,candidates=candidates,
        probabilities=[.5 if train else int(j==action) for j in range(len(candidates))],
        joint=q,oneStep=one,quote=quote,price=.4,remaining=16-s['spent'],used=s['used'],locked=s['locked'],
        reference=ref,drought=drought,patrol=patrol,misses=s['misses'],last=s['last'])

def consume(s,a,k,accepted,inspected,draw,flip):
    mode=a['mode']
    i=a['index']
    paid=inspected is not None
    assert paid==bool(a['choice'])
    inferred=infer(a['first'],k,paid,draw)
    assert inferred is None or inferred==inspected
    if paid:
        assert not s['used'] and i>=32 and i%4<2 and s['spent']<16
        s['used']=True
        s['spent']+=1
    if i%4==3:s['used']=False
    y=[None,None]
    if mode!='actual':y[a['first']]=inspected
    y[k]=bool(accepted)
    if flip:y.reverse()
    if None not in y:symbol=2*int(y[0])+int(y[1])
    elif y[0] is None:symbol=6+int(y[1])
    else:symbol=4+int(y[0])
    frozen=mode=='static' or (mode=='frozen' and i>=32)
    if not frozen:
        s['last']=None if mode=='reset' else k^flip
        s['misses']=0 if mode=='reset' or True in y else s['misses']+1
        s['mass']=update(s['rows'],s['mass'],symbol)
    if mode=='reset':s['mass']=[1/len(s['rows'])]*len(s['rows'])
    q=forecast(s['rows'],s['mass'])
    if i>=32 and i%4==1:
        s['locked']=choose([2*((HI*q[2-r]+(GRID-HI)*q[1+r])/GRID+q[3]) for r in [0,1]])
    return dict(cursor=i+1,spent=s['spent'],used=s['used'],locked=s['locked'],flip=flip,
        misses=s['misses'],last=s['last'],inferred=inferred,symbol=symbol,frozen=frozen,posterior=q)

def evaluate(c,t,mode,ids,protocol,digest):
    assert t['protocol']==protocol and t['inputs']==digest and t['key']==c['key']
    series=t['cfg']['series']
    assert series and series not in ids and len(t['windows'])==96
    ids.add(series)
    assert t['node'].startswith(('v22.','v24.'))
    check(t['cfg'],dict(tenantId='paired',mode=mode,series=series,firstAt=10000))
    s=start(mode)
    prev=None
    path=[]
    costs=[]
    meter=dict(user=0,system=0,wall=0.)
    expected=discord=realized=loss=brier=0.
    inspections=delayed=duals=forced=rotated=drought=0
    hitBrier=0.
    next_action=None
    for i,w in enumerate(t['windows']):
        a=json.loads(w['receipt'])
        check(a,receipt(plan(s,i,c['swaps'][i] if i<32 else 0,mode),series,prev))
        assert a['probabilities']==([.5,.5] if i<32 else [int(j==a['action']) for j in range(len(a['candidates']))])
        if next_action is not None:assert next_action==a['action']
        assert w['binding']==native_hash(w)
        r,y,hit,rescue,cost=old.native(w,i,a,c,ids)
        qlaw=r['information']['decision']
        assert qlaw['behaviorProbabilities']=={x:int(x==a['selected']) for x in qlaw['candidates']}
        assert cost<=2.6+1e-12
        costs.append(cost)
        k=old.S.index(r['decision']['chosenModel'])
        z=r['information'].get('observation')
        extra=z['qualifies'] if z else None
        fact=dict(key=w['binding'],action=r['decision']['id'],operation=r['operationId'],chosen=k,
            hit=bool(hit),query=r['information']['decision']['id'],inspection=z['operationId'] if z else None,
            inspected=extra,observedAt=r['observation']['at'])
        state=consume(s,a,k,hit,extra,c['draws'][i][1],c['flips'][i] if mode=='shuffle' else 0)
        result=w['result']
        check(result['fact'],fact)
        check(result['state'],state)
        assert set(result)=={'fact','state','anchor'}
        prev=old.sha(js([prev,result['fact'],result['state']]).encode())
        assert result['anchor']==prev
        m=w['meter']
        assert m.keys()==meter.keys() and all(type(v) in (float,int) and isfinite(v) and v>=meter[j] for j,v in m.items())
        meter=m
        path.append([a['choice'],a['first'],k,hit])
        next_action=None
        if i<32:continue
        q=a['joint']
        truth=2*int(y['s0'])+int(y['s1'])
        loss-=log(q[truth])
        brier+=sum((p-(j==truth))**2 for j,p in enumerate(q))
        discord+=q[1]+q[2]
        realized+=int(truth in (1,2))
        chosen=a['oneStep'][a['action']]
        expected+=chosen['net']
        hitBrier+=(chosen['hit']-hit)**2
        forced+=int(a['reference']<2<=a['action'])
        rotated+=int(a['reference']!=a['action'] and a['action']<2)
        drought+=int(a['drought'])
        if a['quote'] and mode in ('baseline','original'):
            branch=a['quote']['options'][a['action']]['branches']
            next_action,=[x['next'] for x in branch if x['symbol']==state['symbol']]
        if z:
            inspections+=1
            delayed+=i%4
            duals+=int(k!=a['first'])
    assert inspections==s['spent']<=16 and not s['used']
    hits=sum(v[3] for v in path[32:])
    later=sum(v[3] for i,v in enumerate(path) if i>=32 and i%4>=2)
    logical=(105*hits-64*22-4*inspections)/10
    check(logical,10*hits-fsum(costs[32:]))
    cpu=(meter['user']+meter['system'])/1000
    wall=meter['wall']
    charge=.001*cpu+.0001*wall
    assert cpu<=90000 and wall<=180000 and fsum(costs)+charge<=320
    return dict(hits=hits,later=later,reads=inspections,delayed=delayed,duals=duals,logical=logical,net=logical-charge,
        cpuMs=cpu,wallMs=wall,credits=fsum(costs)+charge,expected=expected,discord=discord,realized=realized,
        logLoss=loss/64,brier=brier/64,hitBrier=hitBrier/64,drought=drought,forced=forced,rotated=rotated,path=path)

def aggregate(series,modes):
    out={}
    for m in modes:
        scores=[x['scores'][m] for x in series]
        out[m]={k:round(fsum(row[k] for row in scores)/(len(series) if k in ('logLoss','brier','hitBrier') else 1),8)
                for k in scores[0] if k!='path'}
    return out

def grade():
    data,spec,digest=load()
    modes=spec['arms']
    folder='traces'
    assert {p.name for p in (HERE/folder).iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in modes}
    meta={c['key']:c for c in spec['cases']}
    seen=set()
    series=[]
    for c in data['cases']:
        key=c['key']
        src=meta[key]['source']
        owner=spec['sources'][src]['repo'].split('/')[0].lower()
        scores={m:evaluate(c,trace(key,m,folder),m,seen,data['protocol'],digest) for m in modes}
        for row in scores.values():assert row['path'][:32]==scores['full']['path'][:32]
        assert scores['reset']['path']==scores['static']['path']
        series.append(dict(key=key,source=src,owner=owner,scores=scores))
    owners={k:aggregate([r for r in series if r['owner']==k],modes) for k in sorted({x['owner'] for x in series})}
    return dict(protocol=data['protocol'],inputs=digest,pooled=aggregate(series,modes),owners=owners,series=series)

def emit(name,result):
    if not __debug__:raise RuntimeError('assertions required')
    if sys.argv[1:]==['--record']:
        with (HERE/(name+'.json')).open('x',newline='\n') as f:json.dump(result,f,allow_nan=False)
    else:
        assert not sys.argv[1:]
        check(read(name),result)

if __name__=='__main__':
    result=grade()
    for mode,row in result['pooled'].items():print(mode,row)
    emit('scores',result)
