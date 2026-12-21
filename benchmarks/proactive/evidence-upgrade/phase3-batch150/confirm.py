"""Held-out native results and independent reconstruction of the matched controls."""
import gzip,json,sys,hashlib
from math import fsum
from pathlib import Path
import importlib.util
HERE=Path(__file__).resolve().parent
module=importlib.util.spec_from_file_location('confirmation_data',HERE/'data.py')
archive=importlib.util.module_from_spec(module)
module.loader.exec_module(archive)
D=HERE.parent/'phase3-batch149'
sys.path.insert(0,str(D))
from reference import old,check,js,load,prior
from oracle import posterior,rank,distribution,subset,UNIFORM
from path import evaluate,LO,HI
from scope import hosts

def read(name):return json.loads((HERE/(name+'.json')).read_bytes())

def sources():
    freeze=(HERE/'freeze.json').read_bytes()
    assert old.sha(freeze)=='2f0edeb5894e935673bf86131400535566e960dc38550a1e8d213924feeb435a'
    for key,h in json.loads(freeze).items():
        raw=(HERE.parents[3]/key).read_bytes()
        assert h in (old.sha(raw),old.sha(raw.replace(b'\r\n',b'\n'))),key
    _,prev,_=load()
    used={x['repo'].lower() for x in prev['sources']}
    for n in range(125,149):
        p=HERE.parent/f'phase3-batch{n}'/'protocol.json'
        if p.exists():used.update(s['repo'].lower() for s in json.loads(p.read_bytes()).get('sources',[]) if type(s)==dict and 'repo' in s)
    spec=archive.spec()
    names={s['repo'].lower() for s in spec['sources']}
    assert len(names)==len(spec['sources'])==9 and names.isdisjoint(used)
    assert prior==read('prior')
    data=archive.materialize()
    assert data==read('inputs') and len(data['cases'])==len(data['eligible'])*4>0
    return data,spec,old.sha((HERE/'inputs.json').read_bytes())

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
    for p in D.glob('source-*/snapshots.json'):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}

def tape(meta,rep):
    if rep<0:return meta['swaps'],[p[1] for p in meta['draws']],meta['flips']
    key='fresh-'+str(meta['source'])+'-'+str(meta['repeat'])
    b=hashlib.shake_256(js(['paired-direction.v1/all-draws',key,rep]).encode()).digest(800)
    return [x%2 for x in b[:32]],[int.from_bytes(b[p:p+6],'big') for p in range(128,704,6)],[x%2 for x in b[32:128]]

def simulate(c,m,randomness,keep=False):
    order,actions,flips=randomness
    mass=UNIFORM
    k=hits=later=reads=redirects=0
    path=[]
    for i,d in enumerate(actions):
        offer=i>=32 and i%4==0
        if i<32:k=order[i]
        paid=False
        if offer:
            q=distribution(mass)
            k=rank(q)
            paid=m!='free' and (HI-LO)*105*q[k+1]>4*2**48
        u=k^int(d>=HI)
        seen=c['values'][i][k]<=1000 if paid else None
        a=k^int(d>=(LO if seen is False else HI))
        hit=int(c['values'][i][a]<=1000)
        if keep:path.append([0,k,a,hit])
        reads+=int(paid)
        redirects+=int(a!=u)
        if i>=32:
            hits+=hit
            if i%4:later+=hit
        if m in ('static','reset') or (m=='frozen' and i>=32):
            if offer:k=rank(distribution(mass))
            continue
        flip=flips[i] if m=='shuffle' else 0
        if m=='guard':
            label=hit if u==a else seen
            assert label is not None and label<=hit
            mask=subset(u,label)
        else:
            mask=subset(a^flip,hit)
            if paid and m!='actual':mask&=subset(k^flip,seen)
        mass=posterior(mass,mask)
        if offer:k=rank(distribution(mass))
    r=dict(hits=hits,later=later,reads=reads,redirects=redirects,logical=(105*hits-4*reads-22*64)/10)
    return dict(**r,path=path) if keep else r

def summarize(rows,modes):
    return {m:{k:round(fsum(r[m][k] for r in rows),9) for k in rows[0][m]} for m in modes}

def grade():
    data,spec,digest=sources()
    stream=read('controls')
    modes=['guard','free','full','frozen','static','reset','shuffle','actual']
    assert stream['modes']==modes and len(stream['rows'])==64 and spec['arms']==modes[:2]
    meta={x['key']:x for x in spec['cases']}
    assert {p.name for p in (HERE/'path-traces').iterdir()}=={
        c['key']+'-'+m+'.json.gz' for c in data['cases'] for m in spec['arms']}
    seen=set()
    rows=[]
    sims=[]
    for rep,archive_row in enumerate([stream['fixed'],*stream['rows']],-1):
        fixed={}
        for c in data['cases']:
            key=c['key']
            t=tape(meta[key],rep)
            fixed[key]={m:simulate(c,m,t) for m in modes}
            if rep>=0:continue
            ref=simulate(c,'free',t,True)
            scores={}
            for m in spec['arms']:
                with gzip.open(HERE/'path-traces'/f'{key}-{m}.json.gz') as f:trace=json.load(f)
                result=evaluate(c,trace,m,seen,data['protocol'],digest,ref)
                check(fixed[key][m],{k:result[k] for k in fixed[key][m]})
                scores[m]=result
            rows.append(dict(key=key,source=meta[key]['source'],**scores))
        check(archive_row,fixed)
        sims.append(summarize(list(fixed.values()),modes))
    native=summarize(rows,spec['arms'])
    group={str(i):summarize([r for r in rows if r['source']==i],spec['arms']) for i in data['eligible']}
    differences={i:round(s['guard']['logical']-s['free']['logical'],1) for i,s in group.items()}
    omissions={i:round(fsum(x for j,x in differences.items() if j!=i),1) for i in differences}
    def compare(left,right):
        def diff(s,k):return round(s[left][k]-s[right][k],1)
        out={}
        for k in ('logical','later','hits','reads'):
            v=[diff(s,k) for s in sims[1:]]
            out[k]=dict(fixed=diff(sims[0],k),mean=fsum(v)/64,wins=sum(x>0 for x in v),
                        losses=sum(x<0 for x in v),minimum=min(v),maximum=max(v))
        return out
    contrasts={k:compare('guard',k) for k in modes[1:]}
    def positive(d):return all(d[k][metric]>0 for k in ('logical','later') for metric in ('fixed','mean'))
    gates=dict(enough=len(group)>=5,reference=True,majority=sum(x>0 for x in differences.values())*2>len(group),
               omission=min(omissions.values())>0,logical=native['guard']['logical']>native['free']['logical'],
               metered=native['guard']['net']>native['free']['net'],redraw=contrasts['free']['logical']['mean']>0)
    scope=overlap(data)
    clean=[i for i,r in scope.items() if not (r['unknown'] or r['training'] or r['previous'] or r['peers'])]
    return dict(passed=all(gates.values()),promotion=False,gates=gates,scope=scope,clean=clean,
        cleanLogical=round(fsum(differences[i] for i in clean),1) if clean else None,
        history=all(positive(contrasts[k]) for k in ('static','reset','frozen','shuffle')),
        paidMemory=positive(compare('full','guard')),fullVsGuard=compare('full','guard'),contrasts=contrasts,
        differences=differences,omissions=omissions,native=native,fixed=sims[0],sources=group,series=rows)

if __name__=='__main__':
    if not __debug__:raise SystemExit('assertions required')
    result=grade()
    for k in ('gates','scope','cleanLogical','history','paidMemory','differences','native','fixed'):print(k,result[k],flush=True)
    if sys.argv[1:]==['--record']:
        with (HERE/'confirmation.json').open('x',newline='\n') as f:json.dump(result,f,allow_nan=False,indent=2)
    else:
        assert not sys.argv[1:]
        check(read('confirmation'),result)
