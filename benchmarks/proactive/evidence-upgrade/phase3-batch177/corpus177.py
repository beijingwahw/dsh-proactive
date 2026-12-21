"""Archive immutable Upptime readings. Never contact the monitored sites."""
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request,urlopen
from hashlib import sha256
import secrets
from pathlib import Path
import time,re,json,sys
HERE=Path(__file__).resolve().parent
PROTOCOL=(HERE/'protocol.sha256').read_text().strip() if (HERE/'protocol.sha256').is_file() else None
BASE=HERE.parent
ROOT=HERE.parents[3]
def read(path):return json.loads(path.read_bytes())
def digest(path):return sha(path.read_bytes())
def sha(b):return sha256(b).hexdigest()
def spec():
    raw=(HERE/'protocol.json').read_bytes()
    assert sha(raw)==PROTOCOL
    return json.loads(raw)


def common_dates(meta):
    return set.intersection(*[{v[0][:10] for v in meta['index'][s]
        if '2026-01-01'<=v[0][:10]<='2026-12-15'} for s in meta['spec']['sites']])


def days(i,source):
    raw=(HERE/f'meta-{i}.json').read_bytes()
    assert sha(raw)==source['hash']
    meta=json.loads(raw)
    assert source==dict(**meta['spec'],hash=source['hash'])
    assert len(list(common_dates(meta)))>=120
    tables=[]
    for site in source['sites']:
        byday={}
        for t,h in meta['index'][site]:
            assert re.fullmatch('[a-f0-9]{40}',h)
            d=t[:10]
            if '2026-01-01'<=d<='2026-12-15':byday[d]=max((t,h),byday.get(d,('','')))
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
        cache=HERE.parents[3]/'.verifier-tmp'/'b177-source'
        cache.mkdir(parents=True,exist_ok=True)
        def download(name):
            url='https://raw.githubusercontent.com/'+source['repo']+'/'+name
            out=cache/sha(url.encode())
            if not out.exists():
                for n in range(7):
                    try:
                        with urlopen(Request(url,headers={'User-Agent':'dsh-research-replay'}),timeout=25) as f:data=f.read()
                        if name.endswith('.yml'):assert 'status:' in data.decode()
                        out.write_bytes(data)
                        break
                    except OSError as exc:
                        if getattr(exc,'code',0)==404:raise
                        if n==6:raise
                        time.sleep(min(2**n,12))
            return out.read_text(encoding='utf8')
        try:license=download(source['ref']+'/history/LICENSE')
        except OSError as exc:
            if getattr(exc,'code',0)!=404:raise
            license=download(source['ref']+'/LICENSE')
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



def screen(eligible):
    from urllib.parse import urlsplit
    def hosts(path):
        names=set()
        absent=0
        for v in json.loads(path.read_bytes()).values():
            urls=re.findall(r'(?m)^url: (.+)$',v)
            targets={s for u in urls if (s:=urlsplit(u.strip()).hostname)}
            absent+=int(len(targets)!=1)
            names.update(s.lower().rstrip('.') for s in targets)
        return names,absent
    known=set()
    for i in range(125,177):
        for p in (HERE.parent/f'phase3-batch{i}').glob('source-*/snapshots.json'):
            known.update(hosts(p)[0])
    accepted=[]
    for i in eligible:
        names,absent=hosts(HERE/f'source-{i}/snapshots.json')
        raw=read(HERE/f'source-{i}/snapshots.json')
        stable=[{urlsplit(u.strip()).hostname for path,v in raw.items() if path.endswith('/history/'+site+'.yml')
                 for u in re.findall(r'(?m)^url: (.+)$',v)} for site in spec()['sources'][i]['sites']]
        reason='unresolved' if absent or len(names)!=2 or any(len(h)!=1 for h in stable) else 'previous' if names&known else 'eligible'
        print('source',i,reason)
        if reason=='eligible':
            accepted.append(i)
            known.update(names)
    return accepted

def materialize():
    cfg=spec()
    streams=[observations(i,s,False) for i,s in enumerate(cfg['sources'])]
    eligible=screen([i for i,d in enumerate(streams) if len(d)==104 and
               d[72][0]>='2026-11-09' and d[-1][0]>='2026-12-13'])
    dates=[[t for t,_ in streams[i]] for i in eligible]
    assert len(cfg['sources'])==8 and len(cfg['tapes'])==4
    assert all(len(t)==96 and all(type(u)==int and 0<=u<2**48 for u in t) for t in cfg['tapes'])
    assert len(cfg['cases'])==len({c['key'] for c in cfg['cases']})==4*len(cfg['sources'])
    print('first evaluation days',[(i,d[72][0]) for i,d in enumerate(streams) if len(d)==104])
    cases=[]
    for j,c in enumerate(cfg['cases']):
        assert (c['source'],c['repeat'],c['order'])==(j//4,j//2%2,j%2)
        assert len(c['draws'])==96 and all(len(d)==2 and all(type(v)==int and 0<=v<2**48 for v in d) for d in c['draws'])
        assert len(c['swaps'])==96 and set(c['swaps'])=={0,1}
        assert len(c['flips'])==32 and set(c['flips'])=={0,1}
        base=j-j%2
        assert all(c[k]==cfg['cases'][base][k] for k in ('draws','swaps','flips'))
        if c['source'] not in eligible:continue
        data=streams[c['source']]
        cols=[1,0] if c['order'] else [0,1]
        den=[sum(sorted(v[j] for _,v in data[:8])[3:5]) for j in cols]
        values=[[2000*v[j]//d for j,d in zip(cols,den,strict=True)] for _,v in data[8:]]
        cases.append(dict(**c,values=values))
    return dict(protocol=PROTOCOL,dates=dates,eligible=eligible,arms=cfg['arms'],cases=cases)


def write(path,value):
    with path.open('x',encoding='utf8',newline='\n') as f:json.dump(value,f,allow_nan=False,separators=(',',':'))


def register():
    def draw():return secrets.randbits(48)
    paths=[HERE/f'meta-{i}.json' for i in range(8)]
    sources=[dict(**read(p)['spec'],hash=digest(p)) for p in paths]
    cases=[]
    for i in range(len(sources)):
        for repeat in range(2):
            draws=[[draw(),draw()] for _ in range(96)]
            swaps=[secrets.randbits(1) for _ in range(96)]
            flips=[secrets.randbits(1) for _ in range(32)]
            for order in [0,1]:
                cases.append(dict(source=i,repeat=repeat,order=order,key=secrets.token_hex(8),
                                  draws=draws,swaps=swaps,flips=flips))
    previous=read(BASE/'phase3-batch175/protocol.json')
    cfg=dict(version='inspection-rollout.v1',sources=sources,arms=['random'],
      modes=['prudent','myopic','support','lookahead','masked','frozen','shuffle','reset','static','never'],
      primary=['prudent','support'],cap=previous['cap'],costs=previous['costs'],
      novelty='First measurement retrieval here. All 8 fixed on dates and file metadata. Use all streams with 104 valid paired dates, last 32 beginning on or after Nov 9 2026 and ending on or after Dec 13 by Dec 15, two stable previously unseen hosts. No substitution.',
      timing='One stream per run. Common 64 as B175. Up to 16 reads on odd tasks 65 through 95 inclusive. No cross-stream sharing. Dates may have gaps.',
      rule='At each opportunity compare zero to immediate mean less one posterior SD of conditional gain plus expected positive-part improvement of that same criterion for the next purchase. Include intervening free outcome, adaptive reference ranking. Zero continuation on last. Strict threshold 1e-10. No feedback from extra bit into ranking.',
      interventions='Myopic drops continuation. Support drops both penalty and continuation. Lookahead drops only penalty. Masked removes test disclosures on write. Shuffle randomizes roles on write. Frozen and static suppress test updates, reset clears after each action. All three inert controls have zero continuation. Never forbids test reads.',
      gates='At least 3 eligible sources. Strictly higher logical, metered, integrated and late reward than support, positive logical on at least 3 panels and more sources won than lost. Learning also requires all four positive differences over every control. No promotion.',
      cases=cases,tapes=[[draw() for i in range(96)] for k in range(4)])
    write(HERE/'protocol.json',cfg)
    (HERE/'protocol.sha256').write_bytes(digest(HERE/'protocol.json').encode())


if __name__=='__main__':
    if not __debug__:raise RuntimeError('enable assertions')
    if sys.argv[1:]==['--register']:
        register()
        sys.exit()
    if sys.argv[1:]==['--fetch']:
        def fetch(pair):
            i,s=pair
            if not (HERE/f'source-{i}'/'snapshots.json').exists():observations(i,s,True)
        with ThreadPoolExecutor(3) as pool:list(pool.map(fetch,enumerate(spec()['sources'])))
        with (HERE/'inputs.json').open('x',encoding='utf8',newline='\n') as f:json.dump(materialize(),f,separators=(',',':'))
    else:assert not sys.argv[1:] and materialize()==json.loads((HERE/'inputs.json').read_bytes())
    print(sha((HERE/'inputs.json').read_bytes()))
