"""Project the public calendar first; resolve immutable archive members separately."""
import gzip
import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import runpy
from urllib.parse import quote

here = Path(__file__).resolve().parent
prior = here.parent / 'phase3-batch98'
sha = lambda raw: hashlib.sha256(raw).hexdigest()
protocol_raw = (here / 'protocol.json').read_bytes()
assert sha(protocol_raw) == '9e76ce705496441a43bd5437b6c00ee48b75b16aca56558050018fa1a66b15eb'
protocol = json.loads(protocol_raw)
calendar = runpy.run_path(str(prior / 'admit.py'))
week = 604800000
cutoff = calendar['ms'](protocol['split'])


def public_streams():
    raw = (prior / 'release-times.json').read_bytes()
    assert sha(raw) == protocol['indexSha256']
    dates = json.loads(raw)
    old = calendar['protocol']
    panels = dict(old['candidates'])
    streams = {}
    for provider in protocol['primaryProviders']:
        windows = []
        for at in range(calendar['ms'](old['start']) + week, calendar['ms'](old['end']) + 1, week):
            upstream = max((v for v, t in dates[provider] if t <= at), key=lambda v: tuple(map(int, v.split('.'))))
            candidates = []
            for name in panels[provider]:
                latest = max(((t, v) for v, t in dates[name] if at-week < t <= at), default=None)
                if latest:
                    candidates.append([name, latest[1]])
            windows.append(dict(at=at, version=upstream, candidates=candidates))
        streams[provider] = windows
    return streams


def collect():
    streams = public_streams()
    refs = sorted({(n, v) for windows in streams.values() for w in windows for n, v in w['candidates']})
    print('Unique offered manifests', len(refs), flush=True)
    source = runpy.run_path(str(prior / 'collect.py'))
    source['cache'].mkdir(parents=True, exist_ok=True)
    registry = {n: json.loads(gzip.decompress((prior / 'registries' / (quote(n, safe='') + '.json.gz')).read_bytes()))
                for n in sorted({n for n, v in refs})}
    def load(ref):
        name, version = ref
        return source['read_manifest'](name, version, registry[name]['versions'][version]['dist'])
    with ThreadPoolExecutor(6) as pool:
        members = dict(pool.map(load, refs))
    packed = gzip.compress(calendar['encode'](dict(streams=streams, members=members)), mtime=0)
    calendar['freeze'](here / 'inputs.json.gz', packed)
    calendar['freeze'](here / 'input.sha256', (sha(packed) + '\n').encode())
    print('Verified manifests', len(members), sha(packed))


if __name__ == '__main__':
    if not __debug__: raise RuntimeError('assertions must be enabled')
    collect()
