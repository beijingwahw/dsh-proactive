"""Offline paired intervention fitting. The only data source is B139's early archive."""
from pathlib import Path
from math import fsum,sqrt
import hashlib,json,sys,importlib.util

HERE=Path(__file__).resolve().parent
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    obj=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj

v=module('four',HERE.parent/'phase3-batch141'/'verify.py')
worlds=v.old.states(False)
H,L,G=v.H,v.L,v.GRID


def features(options):
    a,b=options
    left,right=a['pass'],b['pass']
    diff=left-right
    move=a['change']-b['change']
    level=(left+right-1)/2
    return [diff,abs(left-.5)-abs(right-.5),move,a['future']-b['future'],
            a['later'][0]-b['later'][0],diff*level,move*level]


def observe(bits,k,read,u):
    chosen=k if u<G*(H if not read or bits[k] else L) else 1-k
    labels=[y if j==chosen or (read and j==k) else None for j,y in enumerate(bits)]
    return labels,[k,int(read),chosen,int(bits[chosen])]


def branch(model,weights,ref,role,values,actions,coins):
    # Each call owns the child state. step replaces, never edits, internal arrays.
    assert len(values)==len(actions)==16 and len(coins)==4 and role in (0,1,None)
    state=model.copy()
    path=[]
    pay=[]
    for i,(y,u) in enumerate(zip(values,actions,strict=True)):
        rank=v.first(v.old.predictor(worlds,weights),ref)
        choice=None
        if i==0:choice=role
        elif i%4==0:
            plan=v.acquisition('impact',state,rank,ref,coins[i//4])
            if plan['read']:choice=plan['first']
        k=rank if choice is None else choice
        labels,row=observe(y,k,choice is not None,u)
        path.append(row)
        pay.append(v.expected(y,k,choice is not None))
        _,weights=v.step(worlds,state,labels)
    return path,pay


def contrast(left,right):
    return [fsum(left[t]-right[t] for t in times if t%4) for times in (range(4),range(4,16))]


def train(src,rep,mirror):
    dates=src['archive']
    assert len(dates)==36 and dates[-1][0]<='2026-10-08'
    seed=json.dumps(['b142-fit',src['batch'],src['index'],rep],separators=(',',':')).encode()
    raw=hashlib.shake_256(seed).digest(32*6)
    tape=[int.from_bytes(raw[j:j+6],'big') for j in range(0,192,6)]
    roles=(2,1) if mirror else (1,2)
    den=[sum(sorted(d[j] for d in dates[:8])[3:5]) for j in roles]
    y=[[d[j]*2000//n<=1000 for j,n in zip(roles,den,strict=True)] for d in dates[8:]]
    w=[1/75]*75
    for j in range(12):
        k=v.first(v.old.predictor(worlds,w))
        labels,_=observe(y[j],k,j%4==0,tape[j])
        w=v.old.posterior(worlds,w,labels)
    ref=v.first(v.old.predictor(worlds,w))
    model=v.init('impact',w)
    x=features(v.acquisition('impact',model,ref,ref,tape[28])['forecast']['options'])
    left,right=[branch(model,w,ref,j,y[12:],tape[12:28],tape[28:])[1] for j in (0,1)]
    return x,contrast(left,right)


def ridge(rows):
    xs,ys=zip(*rows)
    scales=[max(.0001,sqrt(fsum(x*x for x in col)/len(xs))) for col in zip(*xs)]
    z=[[x/s for x,s in zip(row,scales,strict=True)] for row in xs]
    cols=list(zip(*z))
    def dot(a,b):return fsum(x*y for x,y in zip(a,b,strict=True))/len(z)
    a=[[dot(c,d)+int(i==j) for j,d in enumerate(cols)]+[dot(c,y) for y in zip(*ys)] for i,c in enumerate(cols)]
    for i in range(len(cols)):
        assert a[i][i]>0
        a[i]=[x/a[i][i] for x in a[i]]
        for j in range(len(cols)):
            if i!=j:a[j]=[x-a[j][i]*y for x,y in zip(a[j],a[i],strict=True)]
    return [[round(row[k]/s,12) for row,s in zip(a,scales,strict=True)] for k in (-2,-1)]


def fit():
    raw=(HERE.parent/'phase3-batch139'/'corpus.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest()=='5f7b6190f470abf5a027d1e6ced7db557a9ff9f8e7f7c2b502405a45aa7ac398'
    corpus=json.loads(raw)
    excluded={r['repo'].lower() for r in json.loads((HERE/'protocol.json').read_bytes())['sources']}
    assert len(corpus)==len({r['repo'].lower() for r in corpus}-excluded)==51
    events=[(i,rep,m,*train(src,rep,m)) for i,src in enumerate(corpus) for rep in range(4) for m in range(2)]
    coef=ridge([r[-2:] for r in events])
    return dict(coef=coef,events=events)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    result=fit()
    f=HERE/'fit.json'
    print(len(result['events']),result['coef'])
    if sys.argv[1:]==['--record']:
        with f.open('x',encoding='utf8',newline='\n') as out:json.dump(result,out,allow_nan=False)
    else:
        assert not sys.argv[1:]
        saved=json.loads(f.read_bytes())
        v.check(saved,json.loads(json.dumps(result)))
        table=HERE.parents[3]/'src/runtime/file-paired-horizon-table.ts'
        assert json.loads(table.read_text().split(' = ')[1].split(' as const')[0])==saved['coef']
