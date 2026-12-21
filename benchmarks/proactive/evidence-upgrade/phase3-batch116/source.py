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
PROTOCOL = 'c46e884f65d35858834528ebad8278015fcdcb7b71a1d19d8726297e1aa11f51'


def protocol():
    raw = (HERE/'protocol.json').read_bytes()
    assert hashlib.sha256(raw).hexdigest() == PROTOCOL
    return json.loads(raw)


def latest(index, spec):
    assert set(index) == set(spec['sites'])
    rows = {}
    for site, commits in index.items():
        assert len(commits) == spec['window'] * len(spec['pages'])
        days = {}
        for timestamp, sha in sorted(commits):
            assert re.fullmatch('[a-f0-9]{40}', sha)
            if timestamp <= spec['until']:
                days[timestamp[:10]] = sha
        rows[site] = days
    return [(day,[rows[s][day] for s in spec['sites']])
            for day in sorted(set.intersection(*(set(x) for x in rows.values())),reverse=True)]


def parse(text):
    up = re.findall(r'(?m)^status: (\w+)\s*$', text)
    ms = re.findall(r'(?m)^responseTime: ([0-9]+)\s*$', text)
    if up == ['up'] and len(ms) == 1 and int(ms[0]) > 0:
        return int(ms[0])
    return None


def observations(spec):
    index = json.loads((SOURCE/'index.json').read_bytes())
    records = json.loads((SOURCE/'snapshots.json').read_bytes())
    samples, used = [], set()
    for day, commits in latest(index, spec):
        names = [f'{commit}/history/{site}.yml' for commit,site in zip(commits,spec['sites'])]
        used.update(names)
        values = [parse(records[name]) for name in names]
        if None not in values:
            samples.append(dict(day=day, values=values))
        if len(samples) == 80:
            break
    assert len(samples) == 80 and set(records) == used
    return samples[::-1]


def series(case, samples):
    if case['cohort'].startswith('synthetic-'):
        return case['values']
    assert len(samples)==80
    start = 8+24*case['block']
    if case['scale']=='calibrated':
        from statistics import median
        twice=[int(2*median(s['values'][i] for s in samples[:8])) for i in case['pair']]
        return [[2000*r['values'][i]//d for i,d in zip(case['pair'],twice)] for r in samples[start:start+24]]
    return [[s['values'][i]*case['scale'] for i in case['pair']] for s in samples[start:start+24]]


def fetch():
    spec = protocol()['source']
    repo = spec['repo']
    tmp = HERE.parents[3]/'.verifier-tmp'/'b116-source'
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

    prior = HERE.parent/'phase3-batch115'/'upptime'
    license_text = (prior/'LICENSE').read_text(encoding='utf8')
    index = json.loads((prior/'index.json').read_bytes())
    n = 0
    records = {}
    with ThreadPoolExecutor(4) as pool:
        for day, commits in latest(index,spec):
            names = [f'{c}/history/{site}.yml' for c,site in zip(commits,spec['sites'])]
            records.update(zip(names,pool.map(raw,names)))
            if all(parse(records[name]) is not None for name in names):
                n += 1
            if n == 80:
                break
    assert n == 80
    SOURCE.mkdir()
    (SOURCE/'LICENSE').write_text(license_text,encoding='utf8',newline='\n')
    (SOURCE/'index.json').write_text(json.dumps(index,indent=2),encoding='utf8')
    (SOURCE/'snapshots.json').write_text(json.dumps(records,indent=2),encoding='utf8')
    samples = observations(spec)
    print(len(records), samples[0]['day'], samples[-1]['day'])


if __name__ == '__main__':
    fetch()
