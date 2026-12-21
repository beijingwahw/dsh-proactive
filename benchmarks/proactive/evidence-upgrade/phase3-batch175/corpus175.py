"""Use all unused 104-date pairs whose last 32 start Nov 12/13 and end Dec 15.
Each pair runs independently. No adjacent-day assumption for missing dates."""
from pathlib import Path
from urllib.parse import urlsplit
import re
import sys,json,secrets
HERE=Path(__file__).resolve().parent
BASE=HERE.parent
ROOT=BASE.parents[2]
sys.path.insert(0,str(BASE/'phase3-batch170'))
from corpus import hosts,series,read,sha,fit


def select():
    known=set()
    paths=[]
    pool=[]
    for batch in range(125,175):
        folder=BASE/f'phase3-batch{batch}'
        inputs=folder/'inputs.json'
        eligible=read(inputs)['eligible'] if inputs.exists() and batch>=155 else None
        if eligible is not None:paths.append(inputs)
        for p in sorted(folder.glob('source-*/snapshots.json')):
            j=int(p.parent.name[7:])
            paths.append(p)
            raw=read(p)
            h=hosts(raw)
            if eligible is None or j in eligible:
                known.update(h)
            elif len(h)==2 and None not in h:
                meta=folder/f'meta-{j}.json'
                paths.append(meta)
                m=read(meta)
                by_site=[{urlsplit(re.search(r'(?m)^url: (.+)$',text)[1].strip()).hostname
                          for key,text in raw.items() if key.endswith('/history/'+s+'.yml')}
                         for s in m['spec']['sites']]
                if any(len(group)!=1 for group in by_site):continue
                rows=series(m,raw)
                if len(rows)==104 and rows[72][0] in ('2026-11-12','2026-11-13') and rows[-1][0]=='2026-12-15':
                    pool.append((batch,j,h,m['spec']['repo'],rows))
    old=BASE/'phase3-batch170/protocol.json'
    paths.append(old)
    for r in read(old)['sources']:
        known.update(hosts(read(BASE/f"phase3-batch{r['batch']}/source-{r['index']}/snapshots.json")))
    out=[]
    for batch,j,h,repo,rows in pool:
        if h&known:continue
        known.update(h)
        out.append((dict(batch=batch,index=j,repo=repo,dates=[r[0] for r in rows]),rows))
    return out,paths


def write(path,value):
    with path.open('x',encoding='utf8',newline='\n') as f:json.dump(value,f,allow_nan=False,separators=(',',':'))


def register():
    def draw():return secrets.randbits(48)
    sources=[s for s,_ in select()[0]]
    assert len(sources)==9
    cases=[]
    for i in range(len(sources)):
        for repeat in range(2):
            draws=[[draw(),draw()] for _ in range(96)]
            swaps=[secrets.randbits(1) for _ in range(96)]
            flips=[secrets.randbits(1) for _ in range(32)]
            for order in [0,1]:
                cases.append(dict(source=i,repeat=repeat,order=order,key=secrets.token_hex(8),
                                  draws=draws,swaps=swaps,flips=flips))
    previous=read(BASE/'phase3-batch174/protocol.json')
    cfg=dict(version='inspection-purchase.v1',sources=sources,arms=['random'],
      modes=['support','temporal','smooth','masked','blind','fixed-price','frozen','shuffle','reset','static','never'],
      primary=['support','temporal'],cap=previous['cap'],costs=previous['costs'],
      novelty='Previously archived, excluded from earlier evaluations. Not prospective new measurements. No replacement.',
      timing='One stream per run. Fixed first 64 as B174. One optional read every second opportunity for the next 32. No sharing across dates or streams.',
      interventions='Same direct ranking updated on reference outcomes. Smooth retains positive support, masked hides test disclosures, blind hides past too. Fixed-price freezes only the pricing law. Frozen freezes both. Shuffle swaps labels on precommitted independent fair coins. Reset resets every test task. Static initial belief. Never forbids reads during evaluation.',
      gates='Require strictly higher primary logical, metered, integrated and late reward, positive logical difference on at least 3 panels and more sources won than lost. For learning claims require those four positive deltas versus every other control. Report all failures. No promotion.',
      cases=cases,tapes=[[draw() for i in range(96)] for k in range(4)])
    write(HERE/'protocol.json',cfg)
    (HERE/'protocol.sha256').write_bytes(sha(HERE/'protocol.json').encode())


def materialize():
    selected,_=select()
    cfg=read(HERE/'protocol.json')
    assert cfg['sources']==[s for s,_ in selected] and len(selected)==9
    assert read(BASE/'phase3-batch172/prior.json')==fit()
    assert sha(HERE/'protocol.json')==(HERE/'protocol.sha256').read_text()
    assert len(cfg['cases'])==36 and len(cfg['tapes'])==4
    assert all(len(t)==96 and all(type(u)==int and 0<=u<2**48 for u in t) for t in cfg['tapes'])
    cases=[]
    for j,c in enumerate(cfg['cases']):
        assert (c['source'],c['repeat'],c['order'])==(j//4,j//2%2,j%2)
        if j%2:assert all(c[x]==cases[-1][x] for x in ('draws','swaps','flips'))
        assert len(c['swaps'])==96 and len(c['flips'])==32 and set(c['swaps']+c['flips'])=={0,1}
        assert len(c['draws'])==96 and all(len(t)==2 and all(type(z)==int and 0<=z<2**48 for z in t) for t in c['draws'])
        rows=selected[j//4][1]
        order=[j%2,1-j%2]
        den=[sum(sorted(row[t] for _,row in rows[:8])[3:5]) for t in order]
        values=[[2000*row[t]//d for t,d in zip(order,den,strict=True)] for _,row in rows[8:]]
        cases.append(dict(**c,values=values))
    return dict(eligible=list(range(9)),cases=cases,arms=['random'],protocol=sha(HERE/'protocol.json'))


if __name__=='__main__':
    if not __debug__:raise SystemExit('enable assertions')
    if sys.argv[1:]==['--register']:register()
    elif sys.argv[1:]==['--record']:write(HERE/'inputs.json',materialize())
    else:assert not sys.argv[1:] and materialize()==read(HERE/'inputs.json')
