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
PROTOCOL = '83593f8aa6f36499fd9cf0fa235d771ac37b0ec6b7aa2460c5f9e96dd2f73e0a'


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
        if len(samples) == 72:
            break
    assert len(samples) == 72 and set(records) == used
    return samples[::-1]


def series(case, samples):
    if case['cohort'].startswith('synthetic-'):
        return case['values']
    start = 24*case['block']
    return [[s['values'][i]*case['scale'] for i in case['pair']] for s in samples[start:start+24]]


def fetch():
    spec = protocol()['source']
    repo = spec['repo']
    tmp = HERE.parents[3]/'.verifier-tmp'/'b115-source'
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
    # Filter earlier revisions, including the unused portion of page seven.
    index = {}
    for site in spec['sites']:
        entries = []
        for page in spec['pages']:
            query = 'sha='+spec['ref']+'&path=history/'+site+'.yml&per_page='+str(spec['window'])+'&page='+str(page)
            entries.extend(json.loads(get(f'https://api.github.com/repos/{repo}/commits?'+query)))
        index[site] = [[c['commit']['committer']['date'],c['sha']] for c in entries]
    n = 0
    records = {}
    with ThreadPoolExecutor(4) as pool:
        for day, commits in latest(index,spec):
            names = [f'{c}/history/{site}.yml' for c,site in zip(commits,spec['sites'])]
            records.update(zip(names,pool.map(raw,names)))
            if all(parse(records[name]) is not None for name in names):
                n += 1
            if n == 72:
                break
    assert n == 72
    SOURCE.mkdir()
    (SOURCE/'LICENSE').write_text(license_text,encoding='utf8',newline='\n')
    (SOURCE/'index.json').write_text(json.dumps(index,indent=2),encoding='utf8')
    (SOURCE/'snapshots.json').write_text(json.dumps(records,indent=2),encoding='utf8')
    samples = observations(spec)
    print(len(records), samples[0]['day'], samples[-1]['day'])


if __name__ == '__main__':
    fetch()
