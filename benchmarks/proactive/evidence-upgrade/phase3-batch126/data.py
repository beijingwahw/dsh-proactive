"""Archive immutable Upptime readings. Never contact the monitored sites."""
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request,urlopen
from hashlib import sha256
from itertools import combinations
from pathlib import Path
import time,re,json,sys
HERE=Path(__file__).resolve().parent
PROTOCOL='482cfe8bfc71f84bc636dadecd693db9880858f0c505927c67b7305215cde214'
def sha(b):return sha256(b).hexdigest()
FOLLOWUP='c39b87e3fdc6e84ec5ee8e8d8030d54a2b0f8e82c7b9ff1afe634a1714c32e40'
def spec():
    raw=(HERE/'protocol.json').read_bytes()
    assert sha(raw)==PROTOCOL
    next_raw=(HERE/'followup.json').read_bytes()
    assert sha(next_raw)==FOLLOWUP and json.loads(next_raw)['first']==PROTOCOL
    return json.loads(raw)


def days(i,source):
    raw=(HERE/f'meta-{i}.json').read_bytes()
    assert sha(raw)==source['hash']
    meta=json.loads(raw)
    assert source==dict(**meta['spec'],hash=source['hash'])
    tables=[]
    for site in source['sites']:
        byday={}
        for t,h in meta['index'][site]:
            assert re.fullmatch('[a-f0-9]{40}',h)
            d=t[:10]
            if '2026-01-01'<=d<='2026-12-12':byday[d]=max((t,h),byday.get(d,('','')))
        tables.append(byday)
    for d in sorted(set.intersection(*map(set,tables)),reverse=True):
        yield d,[t[d][1]+'/history/'+s+'.yml' for t,s in zip(tables,source['sites'],strict=True)]


def parse(raw):
    status=re.findall(r'(?m)^status: (\w+)\s*$',raw)
    ms=re.findall(r'(?m)^responseTime: (\d+)\s*$',raw)
    if status==['up'] and len(ms)==1 and int(ms[0])>0:return int(ms[0])
    return None


def observations(i,source,fetch):
    folder=HERE/f'source-{i}'
    if fetch:
        cache=HERE.parents[3]/'.verifier-tmp'/'b126-source'
        cache.mkdir(exist_ok=True)
        def download(name):
            url='https://raw.githubusercontent.com/'+source['repo']+'/'+name
            out=cache/sha(url.encode())
            if not out.exists():
                for n in range(5):
                    try:
                        with urlopen(Request(url,headers={'User-Agent':'dsh-research-replay'}),timeout=16) as f:data=f.read()
                        if name.endswith('.yml'):assert 'status:' in data.decode()
                        out.write_bytes(data)
                        break
                    except OSError:
                        if n==4:raise
                        time.sleep(2**n)
            return out.read_text(encoding='utf8')
        license=download(source['ref']+'/history/LICENSE')
        items={}
    else:items=json.loads((folder/'snapshots.json').read_bytes())
    valid=[]
    used=set()
    with ThreadPoolExecutor(4) as pool:
        for d,names in days(i,source):
            if fetch:items.update(zip(names,pool.map(download,names)))
            used.update(names)
            v=[parse(items[n]) for n in names]
            if None not in v:valid.append((d,v))
            if len(valid)==104:break
    print(source['repo'],len(items),len(valid),valid[-1][0] if valid else None,valid[0][0] if valid else None,flush=True)
    assert set(items)==used
    if fetch:
        folder.mkdir()
        (folder/'LICENSE').write_text(license,encoding='utf8',newline='\n')
        (folder/'snapshots.json').write_text(json.dumps(items,indent=2),encoding='utf8',newline='\n')
    return valid[::-1]


def materialize():
    cfg=spec()
    streams=[observations(i,s,False) for i,s in enumerate(cfg['sources'])]
    assert len(streams[0])==54
    eligible=[z['index'] for z in json.loads((HERE/'followup.json').read_bytes())['individual'] if len(streams[z['index']])==z['minimum']]
    assert eligible
    assert len(cfg['cases'])==len({c['key'] for c in cfg['cases']})==24
    cases=[]
    expected=[(i,list(pair),o) for i,s in enumerate(cfg['sources']) for pair in combinations(range(len(s['sites'])),2) for o in range(2)]
    for c,meta in zip(cfg['cases'],expected,strict=True):
        assert (c['source'],c['pair'],c['order'])==meta
        assert len(c['draws'])==96 and all(len(d)==2 and all(type(v) is int and 0<=v<2**48 for v in d) for d in c['draws'])
        assert len(c['swaps'])==96 and set(c['swaps'])=={0,1}
        if c['source'] not in eligible:continue
        if c['order']:assert all(c[k]==cases[-1][k] for k in ('draws','swaps'))
        data=streams[c['source']]
        cols=c['pair'][::-1] if c['order'] else c['pair']
        baseline=[sum(sorted(v[j] for _,v in data[:8])[3:5]) for j in cols]
        values=[[2000*v[j]//denom for j,denom in zip(cols,baseline)] for _,v in data[8:]]
        cases.append(dict(key=c['key'],draws=c['draws'],swaps=c['swaps'],values=values))
    return dict(protocol=FOLLOWUP,eligible=eligible,arms=cfg['arms'],cases=cases)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    if sys.argv[1:]==['--fetch']:
        for i,s in enumerate(spec()['sources']):
            if not (HERE/f'source-{i}'/'snapshots.json').exists():observations(i,s,True)
        with (HERE/'inputs.json').open('x',encoding='utf8',newline='\n') as f:json.dump(materialize(),f,separators=(',',':'))
    else:assert not sys.argv[1:] and materialize()==json.loads((HERE/'inputs.json').read_bytes())
    print(sha((HERE/'inputs.json').read_bytes()))
