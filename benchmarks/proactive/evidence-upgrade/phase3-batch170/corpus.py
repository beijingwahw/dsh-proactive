"""Archival follow-up. Selection uses availability, dates and source identity only."""
from datetime import date,timedelta
from hashlib import sha256
import json,re,secrets,sys
from pathlib import Path
from urllib.parse import urlsplit

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[3]
BASE=HERE.parent
PREV=BASE/'phase3-batch169'
MODES=['temporal','iid','myopic','masked','frozen','reset','static','shuffle','never']
END=date(2026,12,15)
DATES=[(END-timedelta(days=i)).isoformat() for i in reversed(range(32))]
def read(p):return json.loads(p.read_bytes())
def sha(p):return sha256(p.read_bytes()).hexdigest()
def save(name,value):
    with (HERE/name).open('x',encoding='utf8',newline='\n') as f:json.dump(value,f,separators=(',',':'),allow_nan=False)


def fit():
    prior=read(PREV/'prior.json')
    path=BASE/'phase3-batch139/corpus.json'
    assert sha(path)==prior['corpus']
    chains=[]
    for repo in read(path):
        rows=repo['archive']
        assert len(rows)==36 and rows[-1][0]<='2026-10-08'
        for ordering in [(1,2),(2,1)]:
            scale=[sum(sorted(r[j] for r in rows[:8])[3:5]) for j in ordering]
            seq=[sum((2>>k)*int(r[j]*2000//scale[k]<=1000) for k,j in enumerate(ordering)) for r in rows[8:]]
            assert [(seq.count(i)+1)/32 for i in range(4)]==prior['cells'][len(chains)]
            counts=[[1]*4 for _ in range(4)]
            for i,j in zip(seq,seq[1:]):counts[i][j]+=1
            chains.append([[v/sum(row) for v in row] for row in counts])
    return dict(**prior,chains=chains)


def hosts(raw):
    def host(text):
        urls=re.findall(r'(?m)^url: (.+)$',text)
        h=urlsplit(urls[0].strip()).hostname if len(urls)==1 else None
        return h.lower().rstrip('.') if h else None
    return {host(content) for content in raw.values()}


def series(meta,raw):
    tables=[]
    for site in meta['spec']['sites']:
        table={}
        for stamp,commit in meta['index'][site]:
            d=stamp[:10]
            if '2026-01-01'<=d<=END.isoformat():
                table[d]=max(table.get(d,('','')),(stamp,commit+'/history/'+site+'.yml'))
        tables.append(table)
    assert len(tables)==2
    def reading(content):
        ms=re.findall(r'(?m)^responseTime: (\d+)\s*$',content)
        up=re.findall(r'(?m)^status: (\w+)\s*$',content)==['up']
        return int(ms[0]) if up and len(ms)==1 else 0
    rows=[]
    for d in sorted(set.intersection(*map(set,tables))):
        numbers=[reading(raw.get(t[d][1],'')) for t in tables]
        if min(numbers)>0:rows.append((d,numbers))
    return rows[-104:]


def select():
    known=set()
    pool=[]
    for batch in range(125,170):
        folder=BASE/f'phase3-batch{batch}'
        selection=folder/'inputs.json'
        used=read(selection)['eligible'] if batch>=155 and selection.exists() else None
        for path in sorted(folder.glob('source-*/snapshots.json')):
            j=int(path.parent.name.split('-')[1])
            raw=read(path)
            h=hosts(raw)
            if used is None or j in used:
                known.update(h)
                continue
            meta=read(folder/f'meta-{j}.json')
            rows=series(meta,raw)
            if len(rows)==104 and [r[0] for r in rows[-32:]]==DATES and len(h)>=2 and None not in h:
                pool.append((batch,j,h,rows,meta['spec']['repo']))
    selected=[]
    for batch,j,h,rows,repo in sorted(pool):
        if h&known:continue
        known.update(h)
        selected.append((dict(batch=batch,index=j,repo=repo,dates=[r[0] for r in rows]),rows))
    return selected


def materialize():
    cfg=read(HERE/'protocol.json')
    selected=select()
    assert cfg['sources']==[s for s,_ in selected] and cfg['arms']==MODES and len(selected)==7
    cases=[]
    for j,(s,rows) in enumerate(selected):
        for k in range(4):
            c=cfg['cases'][4*j+k]
            assert c['repeat']==k//2 and c['order']==k%2 and c['source']==j
            assert len(c['draws'])==len(c['swaps'])==96 and set(c['swaps'])=={0,1}
            assert all(len(r)==2 and all(type(x)==int and 0<=x<2**48 for x in r) for r in c['draws'])
            if k%2:assert all(c[key]==cases[-1][key] for key in ('draws','swaps'))
            order=[k%2,1-k%2]
            scale=[sum(sorted(row[t] for _,row in rows[:8])[3:5]) for t in order]
            values=[[2000*row[t]//d for t,d in zip(order,scale,strict=True)] for _,row in rows[8:]]
            cases.append(dict(**c,values=values))
    assert len({c['key'] for c in cases})==len(cases)
    return dict(eligible=list(range(len(selected))),dates=DATES,arms=MODES,cases=cases,protocol=sha(HERE/'protocol.json'))


def register():
    def draw():return secrets.randbits(48)
    sources=[s for s,_ in select()]
    assert len(sources)==7
    cases=[]
    for j in range(len(sources)):
        for rep in range(2):
            draws=[[draw(),draw()] for i in range(96)]
            swaps=[secrets.randbits(1) for i in range(96)]
            for k in range(2):
                cases.append(dict(key=secrets.token_hex(8),source=j,repeat=rep,order=k,draws=draws,swaps=swaps))
    cfg=read(PREV/'protocol.json')
    save('prior.json',fit())
    save('protocol.json',dict(version='transition-trial.v1',sources=sources,arms=MODES,cap=cfg['cap'],
        costs=cfg['costs'],cases=cases,tapes=[[draw() for _ in range(96)] for _ in range(4)],
        population='Previously skipped B155..169 sources. Last 104 valid pairs, final 32 dates contiguous through Dec 15. Exclude unresolved, same-host and prior selected hosts. Training gaps allowed. Post-hoc archives.',
        primary='Temporal minus iid in logical credits on 32 test dates. Report every paired panel, stream, conditional integrated gain, metered net, joint and rescue Brier, and days 80..95. Source aggregate does not isolate effects of shared budget.',
        controls='Equal history through 63. Half prior mass on iid and half on first order Markov. iid removes transition components. Myopic ignores tomorrow. Masked discards paid bits after 63. Shuffle rotates feedback one stream thereafter. Frozen retains forecast at 64. Reset and static start uniform over components. Never disallows test probes.',
        gates='Strictly positive logical, metered, conditional, late differences against all alternatives, lower joint and rescue Brier versus iid, both timing choices, 3/4 positive logical panels versus iid, exact recovery. No deployment.'))
    with (HERE/'protocol.sha256').open('x',newline='\n') as f:f.write(sha(HERE/'protocol.json')+'\n')
    save('inputs.json',materialize())


if __name__=='__main__':
    if not __debug__ or sys.argv[1:]!=['--register']:raise SystemExit('single use --register')
    register()
