from score import HERE,read,load,emit,check,js,start,plan,consume,old
from math import fsum
from urllib.parse import urlsplit
import re,json,hashlib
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
    for p in (p for i in range(145,152) for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json')):
        previous.update(targets(json.loads(p.read_bytes()))[0])
    group={str(i):targets(read('source-'+str(i)+'/snapshots')) for i in data['eligible']}
    return {i:dict(hosts=len(s),unknown=n,training=len(s&prior_hosts),previous=len(s&previous),
                   peers=sorted(j for j,(v,_) in group.items() if s&v and i!=j)) for i,(s,n) in group.items()}


def totals(rows,modes):
    return {m:{k:round(fsum(r[m][k] for r in rows),7) for k in ('hits','later','reads','logical')} for m in modes}

def replay(c,meta,rep,mode):
    raw=hashlib.shake_256(js(['paired-schedule.v1',meta['source'],meta['repeat'],rep]).encode()).digest(704)
    state=start(mode)
    hits=later=0
    for i in range(96):
        d=int.from_bytes(raw[128+i*6:134+i*6],'big')
        a=plan(state,i,raw[i]%2 if i<32 else 0,mode)
        u=a['first']
        extra=c['values'][i][u] if a['choice'] else None
        role=u^int(d>=(old.LO if extra is not None and extra>1000 else old.HI))
        v=c['values'][i][role]
        consume(state,a,role,v<=1000,extra<=1000 if extra is not None else None,d,raw[32+i]%2 if mode=='shuffle' else 0)
        if i>=32 and v<=1000:
            hits+=1
            later+=int(i%4>=2)
    return dict(hits=hits,later=later,reads=state['spent'],logical=(105*hits-4*state['spent']-64*22)/10)

def grade():
    data,spec,digest=load()
    scores=read('scores')
    red=read('redraw')
    assert scores['inputs']==digest and scores['protocol']==data['protocol']
    assert len(red['rows'])==16 and len(scores['series'])==len(data['cases'])
    modes=spec['arms']
    keys={c['key']:c for c in data['cases']}
    meta={c['key']:c for c in spec['cases']}
    assert set(keys)==set(red['fixed'])
    for x in scores['series']:
        key=x['key']
        assert meta[key]['source']==x['source'] and set(red['fixed'][key])==set(modes)
        for m,r in x['scores'].items():
            check(red['fixed'][key][m],dict(hits=r['hits'],later=r['later'],reads=r['reads'],
                logical=float(r['logical']),path=[a[:4] for a in r['path']]))
    draws=[]
    for rep,row in enumerate(red['rows']):
        assert set(keys)==set(row)
        for key,x in row.items():
            assert set(x)==set(modes)
            for m,r in x.items():
                assert 0<=r['later']<=32 and 0<=r['hits']-r['later']<=32 and 0<=r['reads']<=16
                check(r['logical'],(105*r['hits']-4*r['reads']-64*22)/10)
                # Rotating independent check, one complete series per draw per arm.
                if key==data['cases'][rep%len(keys)]['key']:
                    check(r,replay(keys[key],meta[key],rep,m))
        draws.append(totals(list(row.values()),modes))
    pooled=scores['pooled']
    scope=overlap(data)
    clean=[i for i,s in scope.items() if not (s['unknown'] or s['training'] or s['previous'] or s['peers'])]
    def compare(left,right):
        contrasts={}
        for k in ['hits','later','logical','net','reads','logLoss','brier']:
            contrasts[k]=round(pooled[left][k]-pooled[right][k],10)
        for k in ['hits','later','logical','reads']:
            v=[round(x[left][k]-x[right][k],6) for x in draws]
            contrasts[k+'Redraw']=dict(mean=fsum(v)/16,wins=sum(x>0 for x in v),
                losses=sum(x<0 for x in v),minimum=min(v),maximum=max(v))
        owners={i:v[left]['later']-v[right]['later'] for i,v in scores['owners'].items()}
        contrasts['laterByOwner']=owners
        contrasts['cleanLater']=fsum(s['scores'][left]['later']-s['scores'][right]['later'] for s in scores['series'] if str(s['source']) in clean) if clean else None
        contrasts['omissions']={i:fsum(x for j,x in owners.items() if j!=i) for i in owners}
        return contrasts
    contrasts={m:compare('adaptive',m) for m in modes[1:]}
    gates=dict(enough=len(scores['owners'])>=5)
    for name,r in contrasts.items():
        for k in ('later','logical','net'):gates[name+'.'+k]=r[k]>0
        for k in ('later','logical'):gates[name+'.'+k+'Redraw']=r[k+'Redraw']['mean']>0
        if name in ('early','free'):
            gates[name+'.majority']=sum(x>0 for x in r['laterByOwner'].values())*2>len(scores['owners'])
            gates[name+'.omissions']=min(r['omissions'].values())>0
    steps={a+'-'+b:compare(a,b) for a,b in [('early','late'),('actual','free'),('frozen','static')]}
    return dict(passed=all(gates.values()),promotion=False,gates=gates,scope=scope,clean=clean,
                contrasts=contrasts,steps=steps)

if __name__=='__main__':
    result=grade()
    print('Failed gates:',[k for k,v in result['gates'].items() if not v])
    for k,r in {**result['contrasts'],**result['steps']}.items():
        print(k,r['later'],r['laterRedraw']['mean'],r['logical'],r['logicalRedraw']['mean'],r['laterByOwner'])
    emit('results',result)
