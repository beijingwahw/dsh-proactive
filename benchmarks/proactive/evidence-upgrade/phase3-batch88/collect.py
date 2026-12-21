"""Archive acquisitions for a pre-registered weekly review cohort. Never execute package code."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import hashlib
import importlib.util
import json
from pathlib import Path

here=Path(__file__).resolve().parent
raw=(here/'protocol.json').read_bytes()
assert hashlib.sha256(raw).hexdigest()=='194d9174274798cf1344e38e131a7cef01b6724482436a6f687938e1eb16f410'
protocol=json.loads(raw)
spec=importlib.util.spec_from_file_location('archive_reader',here.parent/'phase3-batch86/collect.py')
reader=importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
reader.here=here
reader.cache=here.parents[3]/'.verifier-tmp/batch88-archives'


def collect():
    reader.cache.mkdir(parents=True,exist_ok=True)
    (here/'registries').mkdir(exist_ok=True)
    names=sorted({n for k,names in protocol['streams'].items() for n in [k,*names]})
    with ThreadPoolExecutor(4) as pool: tables=dict(pool.map(reader.registry,names))
    windows,wanted={},{}
    for provider,names in protocol['streams'].items():
        windows[provider]=[]
        lo=reader.instant(protocol['start'])
        while lo<reader.instant(protocol['end']):
            at=lo+timedelta(weeks=1)
            upstream=max((tuple(map(int,v.split('.'))),v) for v,(stamp,_) in tables[provider].items() if stamp<=at)[1]
            wanted[provider,upstream]=tables[provider][upstream][1]
            candidates=[]
            for n in names:
                published=[(stamp,v) for v,(stamp,_) in tables[n].items() if lo<stamp<=at]
                if published:
                    v=max(published)[1]
                    wanted[n,v]=tables[n][v][1]
                    candidates.append([n,v])
            windows[provider].append(dict(at=round(at.timestamp()*1000),version=upstream,candidates=candidates))
            lo=at
    print('immutable members scheduled',len(wanted),flush=True)
    with ThreadPoolExecutor(8) as pool: members=dict(pool.map(reader.member,sorted(wanted.items())))
    reader.freeze(here/'inputs.json.gz',json.dumps(dict(streams=windows,members=members),separators=(',',':')).encode())
    print('completed verified manifests',len(members))


if __name__=='__main__':collect()
