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
PROTOCOL = '0dccd59d2d4d41c45808a215849936ccba2bf0341dc99991b890fcb92cb66588'


def registration():
    raw = (HERE/'protocol.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest() == PROTOCOL
    return json.loads(raw)


def protocol():
    return registration()


def parse(text):
    up = re.findall(r'(?m)^status: (\w+)\s*$', text)
    ms = re.findall(r'(?m)^responseTime: ([0-9]+)\s*$', text)
    if up == ['up'] and len(ms) == 1 and int(ms[0]) > 0:
        return int(ms[0])
    return None


def latest(index,spec):
    entries={}
    for name in spec['sites']:
        days={}
        for t,commit in index[name]:
            assert re.fullmatch('[a-f0-9]{40}',commit)
            day=t[:10]
            if day<=spec['until']:days[day]=max(days.get(day,('','')),(t,commit))
        entries[name]=days
    for day in sorted(set.intersection(*(set(d) for d in entries.values())),reverse=True):
        yield day,[d[day][1] for d in entries.values()]


def observations(spec):
    records=json.loads((SOURCE/'snapshots.json').read_bytes())
    index=json.loads((SOURCE/'index.json').read_bytes())
    used=set()
    days=[]
    for day,commits in latest(index,spec):
        paths=[h+'/history/'+s+'.yml' for h,s in zip(commits,spec['sites'],strict=True)]
        v=[parse(records[k]) for k in paths]
        used.update(paths)
        if None not in v:days.append(dict(day=day,values=v))
        if len(days)==160:break
    assert len(days)==160 and set(records)==used and days[-1]['day']>='2026-01-01'
    return days[::-1]


def series(case, samples):
    if case['cohort'].startswith('synthetic-'):return case['values']
    from statistics import median
    start=32*case['block']
    def value(i,ms):
        ordered=sorted(r['values'][i] for r in samples[start:start+8])
        baseline=median(dict(median=ordered,lower=ordered[:4],upper=ordered[4:])[case['scale']])
        return int(ms*1000//baseline)
    return [[value(j,row['values'][j]) for j in case['pair']] for row in samples[start+8:start+32]]


def fetch():
    spec = protocol()['source']
    repo = spec['repo']
    tmp = HERE.parents[3]/'.verifier-tmp'/'b123-source'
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

    license_text = raw(spec['ref']+'/history/LICENSE')
    index = {}
    cached=HERE.parents[3]/'.verifier-tmp'/'b123-metadata.json'
    if cached.is_file() and hashlib.sha256(cached.read_bytes()).hexdigest()=='2e5afa128dbd7b6bb67da85e11e3266c73621643ea4de781f3435a93b88b6145':
        index=json.loads(cached.read_bytes())
    for site in spec['sites']:
        if site in index:continue
        entries = []
        for page in spec['pages']:
            query = 'sha='+spec['ref']+'&path=history/'+site+'.yml&per_page='+str(spec['window'])+'&page='+str(page)
            entries.extend(json.loads(get(f'https://api.github.com/repos/{repo}/commits?'+query)))
        index[site] = [[c['commit']['committer']['date'],c['sha']] for c in entries]
    assert len(list(latest(index,spec)))>=160
    n = 0
    records = {}
    with ThreadPoolExecutor(6) as pool:
        for day, commits in latest(index,spec):
            names = [f'{c}/history/{site}.yml' for c,site in zip(commits,spec['sites'])]
            records.update(zip(names,pool.map(raw,names)))
            if all(parse(records[name]) is not None for name in names):
                n += 1
            if n == 160:
                break
    assert n == 160
    SOURCE.mkdir()
    (SOURCE/'LICENSE').write_text(license_text,encoding='utf8',newline='\n')
    (SOURCE/'index.json').write_text(json.dumps(index,indent=2),encoding='utf8')
    (SOURCE/'snapshots.json').write_text(json.dumps(records,indent=2),encoding='utf8')
    samples = observations(spec)
    print(len(records), samples[0]['day'], samples[-1]['day'])


if __name__ == '__main__':
    fetch()
