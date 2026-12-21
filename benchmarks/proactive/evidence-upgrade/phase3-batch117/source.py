"""Archive and re-parse Upptime public daily snapshots. No requests to the monitored sites."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import time
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
SOURCE = HERE/'upptime'
PROTOCOL = '5100b39ec3c9a76903fef7a647a5444d0b3dc4ea64c10422347fff4d2ab40ab5'


def protocol():
    raw = (HERE/'protocol.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest() == PROTOCOL
    return json.loads(raw)


def parse(text):
    up = re.findall(r'(?m)^status: (\w+)\s*$', text)
    ms = re.findall(r'(?m)^responseTime: ([0-9]+)\s*$', text)
    if up == ['up'] and len(ms) == 1 and int(ms[0]) > 0:
        return int(ms[0])
    return None


def calendar(spec):
    from datetime import date,timedelta
    previous={}
    entries={site:{} for site in spec['sites']}
    for i in range(107,117):
        root=HERE.parent/('phase3-batch'+str(i))/'upptime'
        previous.update(json.loads((root/'snapshots.json').read_bytes()))
        for site,history in json.loads((root/'index.json').read_bytes()).items():
            for t,commit in history:
                day=t[:10]
                assert re.fullmatch('[0-9a-f]{40}',commit)
                entries[site][day]=max(entries[site].get(day,('','')),(t,commit))
    for first,last in zip(spec['starts'],spec['ends'],strict=True):
        for offset in range(-8,1+(date.fromisoformat(last)-date.fromisoformat(first)).days):
            d=(date.fromisoformat(first)+timedelta(days=offset)).isoformat()
            paths=[entries[s][d][1]+'/history/'+s+'.yml' for s in spec['sites']]
            if offset>=0:assert all(p not in previous for p in paths)
            yield first,offset,d,paths,previous


def observations(spec,read=None):
    archive={} if read else json.loads((SOURCE/'snapshots.json').read_bytes())
    windows={k:[] for k in spec['starts']}
    used=set()
    for first,offset,day,paths,previous in calendar(spec):
        block=windows[first]
        if len(block)==32: continue
        if read:
            missing=[p for p in paths if p not in previous]
            archive.update(zip(missing,read(missing),strict=True))
        values=[parse(previous[p] if p in previous else archive[p]) for p in paths]
        used.update(p for p in paths if p not in previous)
        if offset<0:assert None not in values
        if None not in values:block.append(dict(day=day,values=values,paths=paths))
    assert all(len(group)==32 for group in windows.values()) and used==set(archive)
    assert len({p for group in windows.values() for r in group[8:] for p in r['paths']})==360
    if read:
        SOURCE.mkdir()
        (SOURCE/'LICENSE').write_bytes((HERE.parent/'phase3-batch116/upptime/LICENSE').read_bytes())
        (SOURCE/'snapshots.json').write_text(json.dumps(archive,indent=2),encoding='utf8')
    return list(windows.values())


def series(case, samples):
    if case['cohort'].startswith('synthetic-'):return case['values']
    from statistics import median
    window=samples[case['block']]
    def config(i,ms):
        if case['scale']=='x4':return 4*ms
        calibration=sorted(r['values'][i] for r in window[:8])
        center=median(calibration[:4] if case['scale']=='quartile' else calibration)
        return int(ms*1000//center)
    return [[config(i,row['values'][i]) for i in case['pair']] for row in window[8:]]


def fetch():
    spec = protocol()['source']
    repo = spec['repo']
    tmp = HERE.parents[3]/'.verifier-tmp'/'b117-source'
    tmp.mkdir(parents=True, exist_ok=True)

    def get(url):
        path = tmp/hashlib.sha256(url.encode()).hexdigest()
        if not path.exists():
            for i in range(4):
                try:
                    with urlopen(Request(url,headers={'User-Agent':'dsh-research-replay'}),timeout=16) as stream:
                        data = stream.read()
                    path.write_bytes(data)
                    break
                except OSError:
                    if i == 3:
                        raise
                    time.sleep(2**i)
        return path.read_text(encoding='utf8')

    def raw(name):
        return get(f'https://raw.githubusercontent.com/{repo}/{name}')

    with ThreadPoolExecutor(4) as pool:
        groups=observations(spec,lambda paths:pool.map(raw,paths))
    print([(rows[8]['day'],rows[-1]['day']) for rows in groups])

if __name__=='__main__':fetch()
